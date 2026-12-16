import { firstRow } from "./database";
import { sql, sqlText, type SqlDatabase, type SqlStatement } from "../stores/sql";
import { bounded } from "./options";

type LeaseResult<R extends string> =
  { readonly ok: true } | { readonly ok: false; readonly reason: R };

export interface JobLeases {
  leaseAcquire(
    subjectId: string,
    owner: string,
    leaseMs?: number,
  ): Promise<LeaseResult<"already-running">>;
  leaseRenew(
    subjectId: string,
    owner: string,
    leaseMs?: number,
  ): Promise<LeaseResult<"lost-lease">>;
  leaseRelease(subjectId: string, owner: string): Promise<LeaseResult<"lost-lease">>;
  leaseHolder(subjectId: string): Promise<string | undefined>;
}

export function jobLeases(db: SqlDatabase, now: () => number, ttl: number): JobLeases {
  function expiry(time: number, leaseMs: number) {
    return bounded(time + bounded(leaseMs, "leaseMs"), "expiresAt", Number.MIN_SAFE_INTEGER);
  }

  async function write<R extends string>(
    statement: SqlStatement,
    reason: R,
  ): Promise<LeaseResult<R>> {
    return (await db.run(statement)).length ? { ok: true } : { ok: false, reason };
  }

  return {
    async leaseAcquire(subjectId, owner, leaseMs = ttl) {
      const time = now();
      return write(
        sql(
          `INSERT INTO clockify_job_leases (subject_id, workspace_id, addon_id, owner, expires_at)
           SELECT id, workspace_id, addon_id, ?, ? FROM clockify_job_subjects WHERE id = ?
           ON CONFLICT (subject_id) DO UPDATE
             SET owner = EXCLUDED.owner, expires_at = EXCLUDED.expires_at
             WHERE clockify_job_leases.expires_at < ?
           RETURNING owner`,
          [owner, expiry(time, leaseMs), subjectId, time],
        ),
        "already-running",
      );
    },
    async leaseRenew(subjectId, owner, leaseMs = ttl) {
      return write(
        sql(
          "UPDATE clockify_job_leases SET expires_at = ? WHERE subject_id = ? AND owner = ? RETURNING owner",
          [expiry(now(), leaseMs), subjectId, owner],
        ),
        "lost-lease",
      );
    },
    leaseRelease(subjectId, owner) {
      return write(
        sql("DELETE FROM clockify_job_leases WHERE subject_id = ? AND owner = ? RETURNING owner", [
          subjectId,
          owner,
        ]),
        "lost-lease",
      );
    },
    async leaseHolder(subjectId) {
      const row = await firstRow(
        db,
        sql("SELECT owner FROM clockify_job_leases WHERE subject_id = ? AND expires_at > ?", [
          subjectId,
          now(),
        ]),
      );
      return row ? sqlText(row.owner, "owner") : undefined;
    },
  };
}

export function leaseGuard(db: SqlDatabase, id: string, owner: string, at: number | "owner-only") {
  const lock = db.dialect === "postgres" ? " FOR UPDATE" : "";
  const expiry = at === "owner-only" ? "" : " AND expires_at > ?";
  return sql(
    `EXISTS (SELECT 1 FROM clockify_job_leases WHERE subject_id = ? AND owner = ?${expiry}${lock})`,
    at === "owner-only" ? [id, owner] : [id, owner, at],
  );
}
