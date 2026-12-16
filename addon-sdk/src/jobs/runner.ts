import { jobLifecycle, renewLease, type JobLifecycle } from "./lifecycle";
import { rowProcessor, type ProcessedRow } from "./ledger";
import type { ProcessRow } from "./outcomes";
import { loadSubject } from "./repair";
import { jobFence, JobFenceError, type JobFence, type JobFenceReason } from "./fence";
import { sql, type SqlDatabase } from "../stores/sql";
import { firstRow } from "./database";
import {
  bounded,
  DEFAULT_MAX_CONCURRENT_JOBS,
  DEFAULT_JOB_RENEW_INTERVAL_MS,
  DEFAULT_JOB_SHUTDOWN_WAIT_MS,
  MAX_TIMER_MS,
} from "./options";
import { beginRun, finishRun, interruption, type JobRun } from "./receipts";
import type { JobStateTableSpec, Kind, STANDARD_JOB_STATES } from "./states";
import { createJobStore, type JobStore, type JobStoreOptions } from "./store";
import { isOpenConflict } from "./subjects";

export interface JobRunnerOptions<
  T extends JobStateTableSpec = typeof STANDARD_JOB_STATES,
> extends JobStoreOptions<T> {
  readonly maxConcurrentJobs?: number;
  readonly autoRenew?: boolean;
  readonly renewIntervalMs?: number;
  readonly shutdownWaitMs?: number;
}

interface Identity {
  readonly owner: string;
  readonly receiptId: string;
}

export interface JobContext<
  T extends JobStateTableSpec = typeof STANDARD_JOB_STATES,
> extends Identity {
  /** Check ownership at this instant. The check and an external write cannot be atomic. */
  readonly fence: JobFence;
  /** Pass this hook to the Clockify bridge to check each transport write. */
  readonly writeFence: () => Promise<void>;
  /** Send at most once for each row key. Use the stored marker for read-back. */
  processRow<V>(input: ProcessRow<V>): Promise<ProcessedRow>;
  readonly db: SqlDatabase;
  readonly store: JobStore<T>;
}

export interface StartJob<T extends JobStateTableSpec, R> {
  readonly subjectId: string;
  readonly kind: Kind<T>;
  readonly expectedRevision?: number;
  /** The receipt stores the result as JSON. Keep credentials out of the result. */
  readonly run: (context: JobContext<T>) => R | Promise<R>;
}

export type JobRefusal = {
  readonly status: "refused";
  readonly reason:
    | "shutting-down"
    | "already-running"
    | "too-many-jobs"
    | "invalid-kind"
    | "invalid-state"
    | "conflict"
    | "open-subject-exists"
    | "installation-removed"
    | "lost-lease";
};

type Unsuccessful =
  | { readonly status: "failed"; readonly error: string }
  | { readonly status: "interrupted"; readonly reason: JobFenceReason; readonly error: string };

type Success<R> = { readonly status: "succeeded"; readonly result: R };
export type JobCompletion<R> = Identity & (Success<R> | Unsuccessful);

export type JobStart<R> =
  | JobRefusal
  | (Identity & { readonly status: "started"; readonly completion: Promise<JobCompletion<R>> });

export interface JobRunner<T extends JobStateTableSpec = typeof STANDARD_JOB_STATES> {
  readonly store: JobStore<T>;
  readonly lifecycle: JobLifecycle;
  /** Wait for admission. The started result contains the completion promise. */
  start<R>(job: StartJob<T, R>): Promise<JobStart<R>>;
  /** Wait for the result in this invocation. D1 uses no renewal timer by default. */
  executeOnce<R>(job: StartJob<T, R>): Promise<JobCompletion<R> | JobRefusal>;
  repairInterrupted(): Promise<number>;
  shutdown(): Promise<void>;
}

/** Share one runner across requests to enforce the local concurrency limit. */
export function createJobRunner<const T extends JobStateTableSpec = typeof STANDARD_JOB_STATES>(
  db: SqlDatabase,
  options: JobRunnerOptions<T> = {},
): JobRunner<T> {
  const store = createJobStore(db, options);
  const interrupted = interruption(store);
  const limit = bounded(
    options.maxConcurrentJobs ?? DEFAULT_MAX_CONCURRENT_JOBS,
    "maxConcurrentJobs",
  );
  const waitMs = bounded(
    options.shutdownWaitMs ?? DEFAULT_JOB_SHUTDOWN_WAIT_MS,
    "shutdownWaitMs",
    0,
    MAX_TIMER_MS,
  );
  const renewMs = bounded(
    options.renewIntervalMs ?? DEFAULT_JOB_RENEW_INTERVAL_MS,
    "renewIntervalMs",
    1,
    MAX_TIMER_MS,
  );
  const autoRenew = options.autoRenew ?? db.dialect !== "d1";
  const local = jobLifecycle(limit, waitMs, async (id, owner) => {
    const released = await store.leaseRelease(id, owner);
    if (released.ok) await loadSubject(store, id, "start");
  });

  async function release(id: string, owner: string) {
    try {
      await store.leaseRelease(id, owner).catch(() => undefined);
    } finally {
      local.release(id);
    }
  }

  async function invoke<R>(
    job: StartJob<T, R>,
    run: JobRun<T>,
  ): Promise<(Success<R> & { resultJson: string }) | Unsuccessful> {
    const { owner, receiptId } = run;
    const fence = jobFence(store, run, local.accepting);
    try {
      await fence();
      const result = await job.run({
        owner,
        receiptId,
        db,
        store,
        fence,
        writeFence: async () => {
          await fence();
        },
        processRow: rowProcessor(store, run, fence),
      });
      const resultJson = JSON.stringify(result ?? null);
      if (!resultJson) return { status: "failed", error: "The job result must be JSON." };
      return { status: "succeeded", result, resultJson };
    } catch (error) {
      return error instanceof JobFenceError
        ? { ...interrupted, reason: error.reason }
        : { status: "failed", error: "The job failed." };
    }
  }

  function launch<R>(job: StartJob<T, R>, run: JobRun<T>): JobStart<R> {
    const { owner, receiptId, subject } = run;
    const stop = autoRenew ? renewLease(store, subject.id, owner, renewMs) : () => {};
    let interrupt!: () => void;
    const timeout = new Promise<Unsuccessful>((resolve) => {
      interrupt = () => resolve({ ...interrupted, reason: "shutting-down" });
    });
    const completion = Promise.race([invoke(job, run), timeout])
      .then(async (outcome): Promise<JobCompletion<R>> => {
        const recorded = await finishRun(store, run, outcome);
        if (!recorded && outcome.status !== "interrupted")
          return { owner, receiptId, ...interrupted, reason: "lost-lease" };
        return outcome.status === "succeeded"
          ? { owner, receiptId, status: outcome.status, result: outcome.result }
          : { owner, receiptId, ...outcome };
      })
      .finally(async () => {
        stop();
        await release(subject.id, owner);
      });
    local.running(
      subject.id,
      interrupt,
      completion.catch(() => undefined),
    );
    return { status: "started", owner, receiptId, completion };
  }

  async function refusedStart(
    id: string,
    owner: string,
    stage: "acquire" | "begin",
  ): Promise<JobRefusal> {
    const current = await firstRow(
      db,
      sql(
        `SELECT l.owner FROM clockify_job_subjects s
       JOIN clockify_installations i ON i.workspace_id = s.workspace_id AND i.addon_id = s.addon_id
       LEFT JOIN clockify_job_leases l ON l.subject_id = s.id AND l.expires_at > ?
       WHERE s.id = ? AND i.status = 'ACTIVE'`,
        [store.now(), id],
      ),
    );
    if (!current) return { status: "refused", reason: "installation-removed" };
    if (stage === "acquire") return { status: "refused", reason: "already-running" };
    return { status: "refused", reason: current.owner === owner ? "conflict" : "lost-lease" };
  }

  async function start<R>(job: StartJob<T, R>): Promise<JobStart<R>> {
    const { subjectId, kind, expectedRevision } = job;
    const owner = crypto.randomUUID();
    const reservation = local.reserve(subjectId, owner);
    if (reservation !== "reserved") return { status: "refused", reason: reservation };
    let phase: "reserved" | "leased" | "running" = "reserved";
    try {
      if (!Object.hasOwn(store.states.kinds, kind))
        return { status: "refused", reason: "invalid-kind" };
      const subject = await loadSubject(store, subjectId, "start");
      if (!local.accepting()) return { status: "refused", reason: "shutting-down" };
      if (!subject) return { status: "refused", reason: "installation-removed" };
      if (subject.status === "running") return { status: "refused", reason: "already-running" };
      if (
        subject.revision >= Number.MAX_SAFE_INTEGER - 1 ||
        (expectedRevision !== undefined && expectedRevision !== subject.revision)
      )
        return { status: "refused", reason: "conflict" };
      if (!store.states.kinds[kind].from.includes(subject.state))
        return { status: "refused", reason: "invalid-state" };
      const lease = await store.leaseAcquire(subjectId, owner);
      if (!lease.ok) return refusedStart(subjectId, owner, "acquire");
      phase = "leased";
      if (!local.accepting()) return { status: "refused", reason: "shutting-down" };
      const run = await beginRun(store, subject, kind, owner);
      if (!run) return await refusedStart(subjectId, owner, "begin");
      if (!local.accepting()) {
        await finishRun(store, run, interrupted);
        return { status: "refused", reason: "shutting-down" };
      }
      const result = launch(job, run);
      phase = "running";
      return result;
    } catch (error) {
      if (isOpenConflict(error)) return { status: "refused", reason: "open-subject-exists" };
      throw error;
    } finally {
      if (phase === "leased") await release(subjectId, owner);
      if (phase === "reserved") local.release(subjectId);
    }
  }
  async function executeOnce<R>(job: StartJob<T, R>): Promise<JobCompletion<R> | JobRefusal> {
    const result = await start(job);
    return result.status === "started" ? result.completion : result;
  }

  return {
    store,
    start,
    executeOnce,
    repairInterrupted: store.repairInterrupted,
    shutdown: local.shutdown,
    get lifecycle() {
      return local.state;
    },
  };
}
