import { brandClass } from "../shared/brand";
import { firstRow, sqlInt, sql, type SqlRow, type SqlStatement } from "../stores/sql";
import type { JobRun } from "./receipts";
import type { JobStateTableSpec } from "./states";
import { type Storage } from "./subjects";

export type JobFenceReason = "shutting-down" | "lost-lease" | "installation-removed";

export class JobFenceError extends Error {
  static {
    brandClass(this, "JobFenceError");
  }

  override readonly name = "JobFenceError";
  constructor(readonly reason: JobFenceReason) {
    super(reason);
  }
}

export type JobFence = () => Promise<{ readonly ok: true }>;

/** Apply statements in one transaction only while the run owns the job. */
export type FencedAtomic = (
  statements: readonly SqlStatement[],
) => Promise<readonly (readonly SqlRow[])[]>;

const MAX_CAUSE_DEPTH = 8;

/** The `JobFenceError` in the cause chain of `error`, or `undefined`. A client can wrap the error of a fence that its transport calls. */
export function jobFenceErrorOf(error: unknown): JobFenceError | undefined {
  let next = error;
  for (let depth = 0; next && depth < MAX_CAUSE_DEPTH; depth++) {
    if (next instanceof JobFenceError) return next;
    next = typeof next === "object" ? (next as { cause?: unknown }).cause : undefined;
  }
  return undefined;
}

function owned<T extends JobStateTableSpec>(
  dialect: string,
  { subject, owner }: JobRun<T>,
  at: number,
) {
  return sql(
    `SELECT 1 FROM clockify_job_subjects s
     JOIN clockify_installations i ON i.workspace_id = s.workspace_id AND i.addon_id = s.addon_id
     JOIN clockify_job_leases l ON l.subject_id = s.id AND l.generation = s.generation
     WHERE s.id = ? AND s.generation = ? AND s.workspace_id = ? AND s.addon_id = ?
       AND s.running_owner = ? AND s.state = ? AND i.status = 'ACTIVE'
       AND l.owner = ? AND l.confirmed_until > ?${dialect === "postgres" ? " FOR SHARE" : ""}`,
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
    await fence();
    const check = owned(db.dialect, run, now());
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

export function jobFence<T extends JobStateTableSpec>(
  { db, now }: Storage<T>,
  { subject, owner }: JobRun<T>,
  accepting: () => boolean,
): JobFence {
  function checkLifecycle() {
    if (!accepting()) throw new JobFenceError("shutting-down");
  }
  return async () => {
    checkLifecycle();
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
    checkLifecycle();
    if (!row) throw new JobFenceError("installation-removed");
    if (row.owner !== owner || sqlInt(row.confirmed_until, "confirmed_until") <= now())
      throw new JobFenceError("lost-lease");
    return { ok: true };
  };
}
