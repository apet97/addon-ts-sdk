import { firstRow, sqlInt, sql, sqlText, type SqlDatabase, type SqlStatement } from "../stores/sql";
import { bounded } from "./options";

type LeaseResult<R extends string> =
  { readonly ok: true } | { readonly ok: false; readonly reason: R };

export type SubjectRef = string | { readonly id: string; readonly generation: string };

export interface JobLeases {
  leaseAcquire(
    subject: SubjectRef,
    owner: string,
    leaseMs?: number,
  ): Promise<LeaseResult<"already-running">>;
  leaseRenew(
    subject: SubjectRef,
    owner: string,
    leaseMs?: number,
  ): Promise<LeaseResult<"lost-lease">>;
  leaseRelease(subject: SubjectRef, owner: string): Promise<LeaseResult<"lost-lease">>;
  leaseHolder(subject: SubjectRef): Promise<string | undefined>;
}

function identity(subject: SubjectRef, column = "subject_id") {
  return typeof subject === "string"
    ? sql(
        `${column} = ? AND generation = (SELECT generation FROM clockify_job_subjects WHERE id = ?)`,
        [subject, subject],
      )
    : sql(`${column} = ? AND generation = ?`, [subject.id, subject.generation]);
}

export function acquireLease(subject: SubjectRef, owner: string, time: number, expires: number) {
  const match = identity(subject, "id");
  return sql(
    `INSERT INTO clockify_job_leases (subject_id, generation, workspace_id, addon_id, owner, expires_at)
     SELECT id, generation, workspace_id, addon_id, ?, ? FROM clockify_job_subjects WHERE ${match.sql}
     ON CONFLICT (subject_id) DO UPDATE SET owner = EXCLUDED.owner, expires_at = EXCLUDED.expires_at
       WHERE clockify_job_leases.generation = EXCLUDED.generation AND clockify_job_leases.expires_at <= ?
     RETURNING owner`,
    [owner, expires, ...match.params, time],
  );
}

export function leaseExpiry(time: number, leaseMs: number) {
  return bounded(time + bounded(leaseMs, "leaseMs"), "expiresAt", Number.MIN_SAFE_INTEGER);
}

export function jobLeases(db: SqlDatabase, now: () => number, ttl: number): JobLeases {
  async function write<R extends string>(
    statement: SqlStatement,
    reason: R,
    expires?: number,
  ): Promise<LeaseResult<R>> {
    return (await db.run(statement)).length && (expires === undefined || now() < expires)
      ? { ok: true }
      : { ok: false, reason };
  }

  return {
    async leaseAcquire(subject, owner, leaseMs = ttl) {
      const time = now();
      const expires = leaseExpiry(time, leaseMs);
      return write(acquireLease(subject, owner, time, expires), "already-running", expires);
    },
    async leaseRenew(subject, owner, leaseMs = ttl) {
      const time = now();
      const expires = leaseExpiry(time, leaseMs);
      const match = identity(subject);
      const lock = db.dialect === "postgres" ? " FOR UPDATE" : "";
      const owned = `${match.sql} AND owner = ? AND expires_at > ?`;
      const params = [...match.params, owner, time];
      const [incumbent, changes] = await db.atomic([
        sql(`SELECT generation, expires_at FROM clockify_job_leases WHERE ${owned}${lock}`, params),
        sql(
          `UPDATE clockify_job_leases SET expires_at = ? WHERE ${owned}
           RETURNING subject_id, generation`,
          [expires, ...params],
        ),
      ]);
      const updated = changes.at(0);
      if (updated) {
        const previous = incumbent.at(0);
        const checked = now();
        if (
          previous?.generation === updated.generation &&
          sqlInt(previous.expires_at, "expires_at") > checked &&
          expires > checked
        )
          return { ok: true };
        await db.run(
          sql(
            `DELETE FROM clockify_job_leases
           WHERE subject_id = ? AND generation = ? AND owner = ? AND expires_at = ?`,
            [
              sqlText(updated.subject_id, "subject_id"),
              sqlText(updated.generation, "generation"),
              owner,
              expires,
            ],
          ),
        );
      }
      return { ok: false, reason: "lost-lease" };
    },
    leaseRelease(subject, owner) {
      const match = identity(subject);
      return write(
        sql(
          `DELETE FROM clockify_job_leases WHERE ${match.sql} AND owner = ? AND expires_at > ? RETURNING owner`,
          [...match.params, owner, now()],
        ),
        "lost-lease",
      );
    },
    async leaseHolder(subject) {
      const match = identity(subject);
      const row = await firstRow(
        db,
        sql(
          `SELECT owner,expires_at FROM clockify_job_leases WHERE ${match.sql} AND expires_at > ?`,
          [...match.params, now()],
        ),
      );
      return row && sqlInt(row.expires_at, "expires_at") > now()
        ? sqlText(row.owner, "owner")
        : undefined;
    },
  };
}

export function leaseGuard(
  db: SqlDatabase,
  subject: Exclude<SubjectRef, string>,
  owner: string,
  at: number,
) {
  const lock = db.dialect === "postgres" ? " FOR UPDATE" : "";
  return sql(
    `EXISTS (SELECT 1 FROM clockify_job_leases WHERE subject_id = ? AND generation = ? AND owner = ? AND expires_at > ?${lock})`,
    [subject.id, subject.generation, owner, at],
  );
}
