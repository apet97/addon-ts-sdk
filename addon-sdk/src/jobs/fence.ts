import { brandClass } from "../shared/brand";
import { firstRow, sqlInt, sql } from "../stores/sql";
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
