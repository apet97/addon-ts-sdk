import {
  firstRow,
  sqlInt,
  sql,
  sqlText,
  type SqlDatabase,
  type SqlRow,
  type SqlStatement,
} from "../stores/sql";
import { bounded } from "./options";

type LeaseResult<R extends string> =
  { readonly ok: true } | { readonly ok: false; readonly reason: R };

export type SubjectRef = string | { readonly id: string; readonly generation: string };

export interface JobLeases {
  /** Use a fresh owner ID for each acquisition attempt, including retries. */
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
    `INSERT INTO clockify_job_leases (subject_id, generation, workspace_id, addon_id, owner, expires_at, confirmed_until, acquisition, token)
     SELECT id, generation, workspace_id, addon_id, ?, ?, ?, ?, ? FROM clockify_job_subjects WHERE ${match.sql}
     ON CONFLICT (subject_id) DO UPDATE SET owner = EXCLUDED.owner,
       acquisition = EXCLUDED.acquisition, token = EXCLUDED.token,
       expires_at = EXCLUDED.expires_at, confirmed_until = EXCLUDED.confirmed_until
       WHERE clockify_job_leases.generation = EXCLUDED.generation AND clockify_job_leases.confirmed_until <= ?
     RETURNING owner`,
    [owner, expires, expires, crypto.randomUUID(), crypto.randomUUID(), ...match.params, time],
  );
}

export function leaseExpiry(time: number, leaseMs: number) {
  return bounded(time + bounded(leaseMs, "leaseMs"), "expiresAt", Number.MIN_SAFE_INTEGER);
}

export function jobLeases(
  db: SqlDatabase,
  now: () => number,
  ttl: number,
  canRenew = () => true,
): JobLeases {
  const lost = Object.freeze({ ok: false, reason: "lost-lease" });
  const owned = "subject_id = ? AND generation = ? AND owner = ?";
  const key = `${owned} AND token = ?`;
  function leaseKey(row: SqlRow, owner: string) {
    return [sqlText(row.subject_id, "subject_id"), sqlText(row.generation, "generation"), owner];
  }

  async function write<R extends string>(
    statement: SqlStatement,
    reason: R,
    expires: number,
  ): Promise<LeaseResult<R>> {
    return (await db.run(statement)).length && now() < expires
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
      const expires = leaseExpiry(now(), leaseMs);
      const match = identity(subject);
      const row = await firstRow(
        db,
        sql(
          `SELECT subject_id, generation, expires_at, token FROM clockify_job_leases
           WHERE ${match.sql} AND owner = ? AND expires_at = confirmed_until`,
          [...match.params, owner],
        ),
      );
      if (!row || !canRenew()) return lost;
      const previous = sqlInt(row.expires_at, "expires_at");
      const incumbent = [...leaseKey(row, owner), sqlText(row.token, "token")];
      const checked = now();
      if (checked >= previous) {
        await db.run(
          sql(`DELETE FROM clockify_job_leases WHERE ${key} AND expires_at <= ?`, [
            ...incumbent,
            checked,
          ]),
        );
        return lost;
      }
      if (checked >= expires) return lost;

      const token = crypto.randomUUID();
      const rotated = await firstRow(
        db,
        sql(
          `UPDATE clockify_job_leases SET token = ?
           WHERE ${key} AND confirmed_until = ? AND confirmed_until > ? RETURNING token`,
          [token, ...incumbent, previous, checked],
        ),
      );
      if (!rotated || !canRenew()) return lost;
      const proposal = [...leaseKey(row, owner), token];
      const confirmedAt = now();
      if (confirmedAt >= previous) {
        await db.run(sql(`DELETE FROM clockify_job_leases WHERE ${key}`, proposal));
        return lost;
      }
      if (confirmedAt >= expires) return lost;
      if (expires <= previous) return { ok: true };

      return write(
        sql(
          `UPDATE clockify_job_leases SET expires_at = ?, confirmed_until = ?
           WHERE ${key} AND confirmed_until > ? RETURNING token`,
          [expires, expires, ...proposal, confirmedAt],
        ),
        "lost-lease",
        expires,
      );
    },
    async leaseRelease(subject, owner) {
      const match = identity(subject);
      const row = await firstRow(
        db,
        sql(
          `SELECT subject_id, generation, acquisition, confirmed_until FROM clockify_job_leases
           WHERE ${match.sql} AND owner = ? AND confirmed_until > ?`,
          [...match.params, owner, now()],
        ),
      );
      if (!row) return lost;
      const expires = sqlInt(row.confirmed_until, "confirmed_until");
      const checked = now();
      if (checked >= expires) return lost;
      return write(
        sql(
          `DELETE FROM clockify_job_leases WHERE ${owned} AND acquisition = ? AND confirmed_until > ? RETURNING owner`,
          [...leaseKey(row, owner), sqlText(row.acquisition, "acquisition"), checked],
        ),
        "lost-lease",
        expires,
      );
    },
    async leaseHolder(subject) {
      const match = identity(subject);
      const row = await firstRow(
        db,
        sql(
          `SELECT owner, confirmed_until FROM clockify_job_leases WHERE ${match.sql} AND confirmed_until > ?`,
          [...match.params, now()],
        ),
      );
      return row && sqlInt(row.confirmed_until, "confirmed_until") > now()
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
    `EXISTS (SELECT 1 FROM clockify_job_leases WHERE subject_id = ? AND generation = ? AND owner = ? AND confirmed_until > ?${lock})`,
    [subject.id, subject.generation, owner, at],
  );
}
