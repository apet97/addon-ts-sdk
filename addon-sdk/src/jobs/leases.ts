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
    `INSERT INTO clockify_job_leases (subject_id, generation, workspace_id, addon_id, owner, expires_at, confirmed_until, token)
     SELECT id, generation, workspace_id, addon_id, ?, ?, ?, ? FROM clockify_job_subjects WHERE ${match.sql}
     ON CONFLICT (subject_id) DO UPDATE SET owner = EXCLUDED.owner, token = EXCLUDED.token,
       expires_at = EXCLUDED.expires_at, confirmed_until = EXCLUDED.confirmed_until
       WHERE clockify_job_leases.generation = EXCLUDED.generation AND clockify_job_leases.confirmed_until <= ?
     RETURNING owner`,
    [owner, expires, expires, crypto.randomUUID(), ...match.params, time],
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
      const expires = leaseExpiry(now(), leaseMs);
      const match = identity(subject);
      const lost = { ok: false, reason: "lost-lease" } as const;
      const row = await firstRow(
        db,
        sql(
          `SELECT subject_id, generation, expires_at, token FROM clockify_job_leases
           WHERE ${match.sql} AND owner = ? AND expires_at = confirmed_until`,
          [...match.params, owner],
        ),
      );
      if (!row) return lost;
      const previous = sqlInt(row.expires_at, "expires_at");
      const key = "subject_id = ? AND generation = ? AND owner = ? AND token = ?";
      const ids = [
        sqlText(row.subject_id, "subject_id"),
        sqlText(row.generation, "generation"),
        owner,
      ];
      const incumbent = [...ids, sqlText(row.token, "token")];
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
      const promoted = await firstRow(
        db,
        sql(
          `UPDATE clockify_job_leases SET token = ?, expires_at = ?, confirmed_until = ?
           WHERE ${key} AND expires_at = ? AND expires_at > ? RETURNING token`,
          [token, expires, Math.min(previous, expires), ...incumbent, previous, checked],
        ),
      );
      if (!promoted) return lost;
      const proposal = [...ids, token];
      let confirmed = now();
      if (previous < expires && confirmed < previous) {
        const published = await firstRow(
          db,
          sql(
            `UPDATE clockify_job_leases SET confirmed_until = expires_at
             WHERE ${key} AND confirmed_until > ? RETURNING token`,
            [...proposal, confirmed],
          ),
        );
        if (!published) return lost;
        confirmed = now();
      }
      if (confirmed < Math.min(previous, expires)) return { ok: true };
      if (confirmed >= previous)
        await db.run(sql(`DELETE FROM clockify_job_leases WHERE ${key}`, proposal));
      return lost;
    },
    leaseRelease(subject, owner) {
      const match = identity(subject);
      return write(
        sql(
          `DELETE FROM clockify_job_leases WHERE ${match.sql} AND owner = ? AND confirmed_until > ? RETURNING owner`,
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
