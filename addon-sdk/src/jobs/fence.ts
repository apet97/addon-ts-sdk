import { brandClass } from "../shared/brand";
import { findCause } from "../shared/cause";
import { firstRow, sqlInt, sql, type SqlRow, type SqlStatement } from "../stores/sql";
import { LAST_QUERIES } from "./options";
import type { JobRun } from "./receipts";
import type { JobStateTableSpec } from "./states";
import { type Storage } from "./subjects";

/**
 * Why a run may not go on. `query-limit`: its Worker has sent almost all the D1 queries that Cloudflare allows in one
 * invocation. The jobs of that invocation stop while they can still store how far they came.
 */
export type JobFenceReason =
  "shutting-down" | "lost-lease" | "installation-removed" | "query-limit";

export class JobFenceError extends Error {
  static {
    brandClass(this, "JobFenceError");
  }

  override readonly name = "JobFenceError";
  constructor(
    readonly reason: JobFenceReason,
    /** The job's fence stopped a write before the request left, so Clockify got nothing of it. */
    readonly notSent = false,
  ) {
    super(reason);
  }
}

export type JobFence = () => Promise<{ readonly ok: true }>;

/** Apply statements in one transaction only while the run owns the job. */
export type FencedAtomic = (
  statements: readonly SqlStatement[],
) => Promise<readonly (readonly SqlRow[])[]>;

const advanced = new WeakSet<FencedAtomic>();
/** The run with this transaction finished a part of its work that its next run does not do again. */
export const markAdvanced = (atomic: FencedAtomic) => void advanced.add(atomic);
export const hasAdvanced = (atomic: FencedAtomic) => advanced.has(atomic);

/** The `JobFenceError` in the cause chain of `error`, or `undefined`. A client can wrap the error of a fence that its transport calls. */
export function jobFenceErrorOf(error: unknown): JobFenceError | undefined {
  return findCause(error, (value) => value instanceof JobFenceError);
}

/** A query that gives a row while the run owns its job. */
function owned<T extends JobStateTableSpec>(
  { subject, owner }: JobRun<T>,
  at: number,
  lock: "" | " FOR SHARE" = "",
) {
  return sql(
    `SELECT 1 FROM clockify_job_subjects s
     JOIN clockify_installations i ON i.workspace_id = s.workspace_id AND i.addon_id = s.addon_id
     JOIN clockify_job_leases l ON l.subject_id = s.id AND l.generation = s.generation
     WHERE s.id = ? AND s.generation = ? AND s.workspace_id = ? AND s.addon_id = ?
       AND s.running_owner = ? AND s.state = ? AND i.status = 'ACTIVE'
       AND l.owner = ? AND l.confirmed_until > ?${lock}`,
    [
      subject.id,
      subject.generation,
      subject.workspaceId,
      subject.addonId,
      owner,
      subject.state,
      owner,
      at,
    ],
  );
}

/** What stops a run, behind its fence. */
interface Gate {
  /** Throws when this process stops the run, whoever owns the job. */
  proceed(): void;
  /**
   * Ask before a query of the handler's own, such as one of `ctx.storage`. It throws when the invocation has no room for
   * more. A run that was stopped can still send a few, to store how far it came.
   */
  spend(): void;
  /** End the run for this reason. A handler can catch the error, and the run still ends as interrupted. */
  stop(reason: JobFenceReason): never;
  /** What ended the run first. */
  stopped(): JobFenceError | undefined;
  question(): SqlStatement;
}
const gates = new WeakMap<JobFence, Gate>();
export const gateOf = (fence: JobFence): Gate => gates.get(fence)!;

/**
 * What a job's fence asks, as a query that gives a row while the run owns its job. In `WHERE EXISTS (…)` it lets one
 * statement ask and act: D1 counts the queries of a run. When it gives no row, the fence throws the reason. It throws at
 * once when this process stops the run.
 */
export const fenceQuery = (fence: JobFence): SqlStatement => gateOf(fence).question();

/**
 * Run the ownership check as the first statement of the transaction. Without ownership it inserts a lease row with
 * missing required values, which fails the transaction in every dialect, so no later statement commits. PostgreSQL
 * locks the rows it checked until commit.
 */
export function fencedAtomic<T extends JobStateTableSpec>(
  { db, now }: Storage<T>,
  run: JobRun<T>,
  fence: JobFence,
): FencedAtomic {
  return async (statements) => {
    gateOf(fence).proceed();
    const check = owned(run, now(), db.dialect === "postgres" ? " FOR SHARE" : "");
    const probe = sql(
      `INSERT INTO clockify_job_leases (subject_id, workspace_id, addon_id, owner, expires_at)
       SELECT ?, NULL, NULL, NULL, 0 WHERE NOT EXISTS (${check.sql})`,
      [run.subject.id, ...check.params],
    );
    let results: readonly (readonly SqlRow[])[];
    try {
      results = await db.atomic([probe, ...statements]);
    } catch (error) {
      await fence();
      throw error;
    }
    return results.slice(1);
  };
}

/** `halted` tells why this process stops the run, whoever owns the job. */
export function jobFence<T extends JobStateTableSpec>(
  { db, now }: Storage<T>,
  run: JobRun<T>,
  halted: () => JobFenceReason | undefined,
): JobFence {
  const { subject, owner } = run;
  let stopped: JobFenceError | undefined;
  let last = 0;
  const stop = (reason: JobFenceReason): never => {
    const error = new JobFenceError(reason);
    stopped ??= error;
    throw error;
  };
  const proceed = () => {
    const reason = halted();
    if (reason) stop(reason);
  };
  const fence: JobFence = async () => {
    proceed();
    const row = await firstRow(
      db,
      sql(
        `SELECT l.owner, l.confirmed_until FROM clockify_job_subjects s
       JOIN clockify_installations i ON i.workspace_id = s.workspace_id AND i.addon_id = s.addon_id
       LEFT JOIN clockify_job_leases l ON l.subject_id = s.id AND l.generation = s.generation
         AND l.owner = ? AND l.confirmed_until > ? AND s.running_owner = ? AND s.state = ?
       WHERE s.id = ? AND s.generation = ? AND s.workspace_id = ? AND s.addon_id = ? AND i.status = 'ACTIVE'`,
        [
          owner,
          now(),
          owner,
          subject.state,
          subject.id,
          subject.generation,
          subject.workspaceId,
          subject.addonId,
        ],
      ),
    );
    proceed();
    if (!row) return stop("installation-removed");
    if (row.owner !== owner || sqlInt(row.confirmed_until, "confirmed_until") <= now())
      return stop("lost-lease");
    return { ok: true };
  };
  gates.set(fence, {
    proceed,
    spend() {
      if (halted() === "query-limit" && (!stopped || ++last > LAST_QUERIES)) stop("query-limit");
    },
    stop,
    stopped: () => stopped,
    question() {
      proceed();
      return owned(run, now());
    },
  });
  return fence;
}
