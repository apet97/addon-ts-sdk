import { jobLifecycle, renewLease, type JobLifecycle } from "./lifecycle";
import { rowProcessor, type ProcessedRow } from "./ledger";
import type { ProcessRow } from "./outcomes";
import { recoverSubject, repairOpenSlots } from "./repair";
import { assertNever } from "../shared/assert-never";
import {
  fencedAtomic,
  gateOf,
  hasAdvanced,
  jobFence,
  jobFenceErrorOf,
  markAdvanced,
  type FencedAtomic,
  type JobFence,
  type JobFenceReason,
} from "./fence";
import { firstRow, sql, type SqlDatabase } from "../stores/sql";
import {
  bounded,
  DEFAULT_MAX_CONCURRENT_JOBS,
  DEFAULT_JOB_LEASE_MS,
  DEFAULT_MAX_CONCURRENT_ROWS,
  DEFAULT_MAX_QUEUED_ROWS,
  MAX_CONCURRENT_ROWS,
  DEFAULT_JOB_RENEW_INTERVAL_MS,
  DEFAULT_JOB_SHUTDOWN_WAIT_MS,
  MAX_TIMER_MS,
  QUERY_LIMIT_MESSAGE,
} from "./options";
import { beginRun, finishRun, interruption, type Outcome, type JobRun } from "./receipts";
import type { JobStateTableSpec, Kind, STANDARD_JOB_STATES } from "./states";
import { createJobStore, type JobStore, type JobStoreOptions } from "./store";
import { creationFailure, isOpenConflict, type JobSubject } from "./subjects";

export interface JobRunnerOptions<
  T extends JobStateTableSpec = typeof STANDARD_JOB_STATES,
> extends JobStoreOptions<T> {
  readonly maxConcurrentJobs?: number;
  readonly maxConcurrentRows?: number;
  readonly maxQueuedRows?: number;
  /** Renew the lease every `renewIntervalMs` while the run goes on, so that a run can last longer than its lease. Defaults to true. */
  readonly autoRenew?: boolean;
  /** Defaults to a quarter of `leaseMs`, and to 30 seconds at most. With `autoRenew` it must be shorter than `leaseMs`. */
  readonly renewIntervalMs?: number;
  readonly shutdownWaitMs?: number;
}

interface Identity {
  /** The lease owner ID of this run. */
  readonly owner: string;
  /** The ID of the receipt that stores this run's outcome. */
  readonly receiptId: string;
}

export interface JobContext<
  T extends JobStateTableSpec = typeof STANDARD_JOB_STATES,
> extends Identity {
  /** Check ownership at this instant. The check and a later write cannot be atomic; use `fencedAtomic` for database writes. Throws `JobFenceError` with the reason `lost-lease`, `installation-removed`, `shutting-down` or `query-limit`. */
  readonly fence: JobFence;
  /** Pass this hook to the Clockify bridge to check each transport write. It throws as `fence` does. */
  readonly writeFence: () => Promise<void>;
  /** Apply these statements to `db` in one transaction that also checks ownership. While this run owns the job, all commit and the rows of each statement return. Otherwise none commits and it throws `JobFenceError`. */
  readonly fencedAtomic: FencedAtomic;
  /** Send at most once for each row key. Use the stored marker for read-back. Rows past `maxConcurrentRows` wait in a queue of `maxQueuedRows`; a full queue rejects with `RangeError`. */
  processRow<V>(input: ProcessRow<V>): Promise<ProcessedRow>;
  /**
   * Reopen a `created` or `refused` row of this subject, so the next `processRow` with that key takes a new marker and
   * sends once more. Use it only when the target is confirmed gone or the refusal was fixed. Returns false, and changes
   * nothing, for a row that is missing, in progress, pending or `possibly-committed`. Throws as `fence` does.
   */
  releaseRow(rowKey: string): Promise<boolean>;
  /** The subject as this run started: its state, revision, generation and data. */
  readonly subject: JobSubject<T>;
  /** The SQL database that holds the job tables. */
  readonly db: SqlDatabase;
  /** Create, read and move subjects, and read their rows and receipts. */
  readonly store: JobStore<T>;
}

export interface StartJob<T extends JobStateTableSpec, R> {
  readonly subjectId: string;
  readonly kind: Kind<T>;
  readonly expectedRevision?: number;
  readonly expectedGeneration?: string;
  /** Create and admit a new subject in one transaction. An existing ID is a conflict. */
  readonly create?: {
    readonly workspaceId: string;
    readonly addonId: string;
    readonly data?: unknown;
  };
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
    | "lost-lease"
    /** The invocation of the Worker has almost no D1 queries left. */
    | "query-limit";
};

type LiveOutcome<R> = Outcome<R, { readonly reason: JobFenceReason }>;
type Invocation<R> = (
  | (Extract<LiveOutcome<R>, { status: "succeeded" }> & { resultJson: string })
  | Exclude<LiveOutcome<R>, { status: "succeeded" }>
) & {
  /** From when the next period of a scheduled job counts, when it is not the check that started this run. */
  countedFrom?: number;
};
export type JobCompletion<R> = Identity & LiveOutcome<R>;

export type JobStart<R> =
  | JobRefusal
  | (Identity & { readonly status: "started"; readonly completion: Promise<JobCompletion<R>> });

export interface JobRunner<T extends JobStateTableSpec = typeof STANDARD_JOB_STATES> {
  readonly store: JobStore<T>;
  readonly lifecycle: JobLifecycle;
  /** Wait for admission. The started result contains the completion promise. */
  start<R>(job: StartJob<T, R>): Promise<JobStart<R>>;
  /** Wait for the result in this invocation. */
  executeOnce<R>(job: StartJob<T, R>): Promise<JobCompletion<R> | JobRefusal>;
  repairInterrupted(): Promise<number>;
  shutdown(): Promise<void>;
}

/** What the kit adds to a start of its own. */
export interface Scheduled {
  /** The time of the check that found the job due. The next period counts from it. */
  readonly scheduledAt?: number;
  /** False when the invocation has sent almost all the queries that the host allows. */
  readonly room?: () => boolean;
  /**
   * From when the next period counts after a run that stopped for want of room. `advanced`: it finished a part that the
   * next run does not do again.
   */
  readonly countFrom?: (advanced: boolean) => number;
}

/** A runner for the kit's own schedule. */
export interface ScheduledRunner<T extends JobStateTableSpec> extends JobRunner<T> {
  start<R>(job: StartJob<T, R> & Scheduled): Promise<JobStart<R>>;
}

/** Share one runner across requests to enforce the local concurrency limit. */
export function createJobRunner<const T extends JobStateTableSpec = typeof STANDARD_JOB_STATES>(
  db: SqlDatabase,
  options: JobRunnerOptions<T> = {},
): JobRunner<T> {
  return runnerWithLifecycle(db, options, runnerLifecycle(options));
}

export function runnerLifecycle(
  options: Pick<JobRunnerOptions, "maxConcurrentJobs" | "shutdownWaitMs"> = {},
) {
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
  return jobLifecycle(limit, waitMs);
}

export function runnerWithLifecycle<T extends JobStateTableSpec>(
  db: SqlDatabase,
  options: JobRunnerOptions<T>,
  local: ReturnType<typeof jobLifecycle>,
): ScheduledRunner<T> {
  const store = createJobStore(db, options);
  const leaseMs = options.leaseMs ?? DEFAULT_JOB_LEASE_MS;
  const interrupted = interruption(store);
  const rowLimit = bounded(
    options.maxConcurrentRows ?? DEFAULT_MAX_CONCURRENT_ROWS,
    "maxConcurrentRows",
    1,
    MAX_CONCURRENT_ROWS,
  );
  const queueLimit = bounded(options.maxQueuedRows ?? DEFAULT_MAX_QUEUED_ROWS, "maxQueuedRows", 0);
  const renewMs = bounded(
    options.renewIntervalMs ??
      Math.max(1, Math.min(DEFAULT_JOB_RENEW_INTERVAL_MS, Math.floor(leaseMs / 4))),
    "renewIntervalMs",
    1,
    MAX_TIMER_MS,
  );
  const autoRenew = options.autoRenew ?? true;
  if (autoRenew && options.renewIntervalMs !== undefined && renewMs >= leaseMs)
    throw new RangeError(
      `renewIntervalMs (${renewMs}) must be shorter than leaseMs (${leaseMs}), or the lease ends before its renewal.`,
    );
  async function release(subject: { id: string; generation: string }, owner: string) {
    try {
      await store.leaseRelease(subject, owner).catch(() => undefined);
    } finally {
      local.release(subject.id);
    }
  }

  async function invoke<R>(
    job: StartJob<T, R> & Scheduled,
    run: JobRun<T>,
  ): Promise<Invocation<R>> {
    const { owner, receiptId } = run;
    const fence = jobFence(store, run, () => {
      if (!local.accepting()) return "shutting-down";
      return job.room?.() === false ? "query-limit" : undefined;
    });
    const { proceed, stopped } = gateOf(fence);
    const atomic = fencedAtomic(store, run, fence);
    try {
      await fence();
      // The process can shut down while the fence reads the lease.
      proceed();
      const result = await job.run({
        owner,
        receiptId,
        db,
        subject: { ...run.subject },
        store,
        fence,
        writeFence: async () => {
          await fence();
        },
        fencedAtomic: atomic,
        ...rowProcessor(store, run, fence, rowLimit, queueLimit, () => markAdvanced(atomic)),
      });
      // The run caught the error, and what it asked for is not done.
      const caught = stopped();
      if (caught) throw caught;
      const resultJson = JSON.stringify(result ?? null);
      if (!resultJson) return { status: "failed", error: "The job result must be JSON." };
      return { status: "succeeded", result, resultJson };
    } catch (error) {
      const reason = jobFenceErrorOf(error)?.reason;
      if (!reason) return { status: "failed", error: "The job failed." };
      if (reason !== "query-limit") return { ...interrupted, reason };
      return {
        ...interrupted,
        error: QUERY_LIMIT_MESSAGE,
        reason,
        countedFrom: job.countFrom?.(hasAdvanced(atomic)),
      };
    }
  }

  function launch<R>(job: StartJob<T, R> & Scheduled, run: JobRun<T>): JobStart<R> {
    const { owner, receiptId, subject } = run;
    const stop = autoRenew ? renewLease(store, subject, owner, renewMs, leaseMs) : () => {};
    const aborted = { ...interrupted, reason: "shutting-down" } as const;
    let interrupt!: () => void;
    const timeout = new Promise<Invocation<R>>((resolve) => {
      interrupt = () => {
        stop();
        resolve(aborted);
      };
    });
    let force!: () => void;
    let recorded: JobCompletion<R> | undefined;
    const deadline = new Promise<JobCompletion<R>>((resolve) => {
      force = () => {
        interrupt();
        resolve(recorded ?? { owner, receiptId, ...aborted });
      };
    });
    const finalize = Promise.race([invoke(job, run), timeout])
      .then(async ({ countedFrom, ...outcome }): Promise<JobCompletion<R>> => {
        const persisted = await finishRun(store, run, outcome, { countedFrom });
        if (!persisted && outcome.status !== "interrupted")
          return { owner, receiptId, ...interrupted, reason: "lost-lease" };
        return outcome.status === "succeeded"
          ? { owner, receiptId, status: outcome.status, result: outcome.result }
          : { owner, receiptId, ...outcome };
      })
      .then((result) => (recorded = result))
      .finally(async () => {
        stop();
        await release(subject, owner);
      });
    const completion = Promise.race([finalize, deadline]);
    local.running(subject.id, {
      status: "running",
      interrupt,
      force,
      completion: completion.catch(() => undefined),
    });
    return { status: "started", owner, receiptId, completion };
  }

  async function refusedStart(
    subject: { id: string; generation: string },
    owner: string,
    stage: "acquire" | "begin",
  ): Promise<JobRefusal> {
    const current = await firstRow(
      db,
      sql(
        `SELECT l.owner FROM clockify_job_subjects s
       JOIN clockify_installations i ON i.workspace_id = s.workspace_id AND i.addon_id = s.addon_id
       LEFT JOIN clockify_job_leases l ON l.subject_id = s.id AND l.generation = s.generation AND l.confirmed_until > ?
       WHERE s.id = ? AND s.generation = ? AND i.status = 'ACTIVE'`,
        [store.now(), subject.id, subject.generation],
      ),
    );
    if (!current) return { status: "refused", reason: "installation-removed" };
    if (stage === "acquire") return { status: "refused", reason: "already-running" };
    return { status: "refused", reason: current.owner === owner ? "conflict" : "lost-lease" };
  }

  async function start<R>(job: StartJob<T, R> & Scheduled): Promise<JobStart<R>> {
    const { subjectId, kind, expectedRevision, expectedGeneration, create, scheduledAt } = job;
    const owner = crypto.randomUUID();
    const begin = (subject: Parameters<typeof beginRun<T>>[1]) =>
      beginRun(store, subject, kind, owner, scheduledAt);
    let settle!: () => void;
    const settled = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const stopping = { status: "refused", reason: "shutting-down" } as const;
    const reservation = local.reserve(subjectId, settled, scheduledAt !== undefined);
    if (reservation !== "reserved") return { status: "refused", reason: reservation };
    let leased: { id: string; generation: string } | undefined;
    let launched = false;
    try {
      if (!Object.hasOwn(store.states.kinds, kind))
        return { status: "refused", reason: "invalid-kind" };
      const rule = store.states.kinds[kind];
      let run: JobRun<T> | undefined;
      if (create) {
        if (
          expectedGeneration !== undefined ||
          (expectedRevision !== undefined && expectedRevision !== 0)
        )
          return { status: "refused", reason: "conflict" };
        if (!rule.from.includes(store.states.initial))
          return { status: "refused", reason: "invalid-state" };
        const fresh = {
          ...create,
          id: subjectId,
          kind,
          generation: crypto.randomUUID(),
          leaseMs,
        };
        run = await begin(fresh);
        if (!run && (await repairOpenSlots(store, create.workspaceId, create.addonId)))
          run = await begin(fresh);
        if (!run) {
          if (!local.accepting()) return stopping;
          const conflict = await creationFailure(db, subjectId, create.workspaceId, create.addonId);
          return {
            status: "refused",
            reason: conflict.reason === "subject-exists" ? "conflict" : conflict.reason,
          };
        }
        leased = run.subject;
      } else {
        const subject = await recoverSubject(store, subjectId, expectedGeneration);
        if (!local.accepting()) return stopping;
        if (!subject)
          return {
            status: "refused",
            reason: expectedGeneration === undefined ? "installation-removed" : "conflict",
          };
        switch (subject.status) {
          case "running":
          case "repairing":
            return { status: "refused", reason: "already-running" };
          case "unowned":
            break;
          default:
            return assertNever(subject);
        }
        if (
          subject.revision >= Number.MAX_SAFE_INTEGER - 1 ||
          (expectedRevision !== undefined && expectedRevision !== subject.revision)
        )
          return { status: "refused", reason: "conflict" };
        if (!rule.from.includes(subject.state))
          return { status: "refused", reason: "invalid-state" };
        const lease = await store.leaseAcquire(subject, owner);
        if (!lease.ok)
          return !local.accepting() ? stopping : await refusedStart(subject, owner, "acquire");
        leased = subject;
        if (!local.accepting()) return stopping;
        run = await begin(subject).catch(async (error: unknown) => {
          if (
            !isOpenConflict(error) ||
            !(await repairOpenSlots(store, subject.workspaceId, subject.addonId))
          )
            throw error;
          return begin(subject);
        });
        if (!run)
          return !local.accepting() ? stopping : await refusedStart(subject, owner, "begin");
      }
      if (!local.accepting()) {
        await finishRun(store, run, interrupted);
        return stopping;
      }
      const result = launch(job, run);
      launched = true;
      return result;
    } catch (error) {
      if (isOpenConflict(error)) return { status: "refused", reason: "open-subject-exists" };
      throw error;
    } finally {
      try {
        if (!launched) {
          if (leased) await release(leased, owner);
          else local.release(subjectId);
        }
      } finally {
        settle();
      }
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
