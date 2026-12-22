import { firstRow, sql, sqlInt, type SqlDatabase, type SqlStatement } from "../stores/sql";
import { AddonDefinitionError } from "./common";

/** A dispatch slot: its time on the database's clock, and the milliseconds from now until then. */
export interface RequestSlot {
  readonly at: number;
  readonly wait: number;
}

/**
 * The dispatch slots of one workspace, shared by every process and isolate that uses the same
 * database. `take` reserves the next free slot. `owned` is a query that gives a row while a run owns
 * its job: for a run that lost its job, `take` reserves nothing and answers undefined.
 */
export interface SharedRequestBudget {
  take(
    workspaceId: string,
    intervalMs: number,
    owned?: SqlStatement,
  ): Promise<RequestSlot | undefined>;
}

/** The kit migration that creates the shared budget table (see kit.ts). Nothing reads `holder`. */
export const REQUEST_BUDGET_TABLE_SQL = `CREATE TABLE IF NOT EXISTS clockify_addon_request_budget (
  workspace_id TEXT PRIMARY KEY,
  next_at BIGINT NOT NULL,
  holder TEXT NOT NULL
)`;

/** The queue for slots is never this long. A slot further ahead was reserved before the clock was set back. */
const LONGEST_QUEUE_MS = 10_000;

/** The database's clock in epoch milliseconds. It stands still within one statement. */
const SQLITE_CLOCK = "CAST(unixepoch('subsec') * 1000 AS INTEGER)";
const DATABASE_CLOCK: Readonly<Record<SqlDatabase["dialect"], string>> = {
  sqlite: SQLITE_CLOCK,
  d1: SQLITE_CLOCK,
  postgres: "CAST(EXTRACT(EPOCH FROM statement_timestamp()) * 1000 AS BIGINT)",
};

/**
 * One row per workspace holds the time from which the next slot is free, so slots are at least
 * `intervalMs` apart across every process. The reservation is one upsert, which PostgreSQL, SQLite
 * and D1 (one primary) each apply atomically, so two processes never take the same slot, and each
 * request costs one query, however many wait. The database's clock counts for every process, so
 * their own clocks need not agree.
 */
export function sqlRequestBudget(db: SqlDatabase): SharedRequestBudget {
  const clock = DATABASE_CLOCK[db.dialect];
  return {
    async take(workspaceId, intervalMs, owned) {
      const row = await firstRow(
        db,
        sql(
          // SQLite needs a WHERE before ON CONFLICT.
          `INSERT INTO clockify_addon_request_budget AS budget (workspace_id, next_at, holder)
           SELECT ?, ${clock} + ?, '' WHERE ${owned ? `EXISTS (${owned.sql})` : "1 = 1"}
           ON CONFLICT (workspace_id) DO UPDATE SET next_at =
             CASE WHEN budget.next_at BETWEEN ${clock} AND ${clock} + ${LONGEST_QUEUE_MS} THEN budget.next_at + ?
             ELSE excluded.next_at END
           RETURNING next_at, ${clock} AS now`,
          [workspaceId, intervalMs, ...(owned?.params ?? []), intervalMs],
        ),
      );
      if (row) {
        const at = sqlInt(row.next_at, "next_at") - intervalMs;
        return { at, wait: at - sqlInt(row.now, "now") };
      }
      if (!owned) throw new Error("The request budget reservation returned no row.");
      return undefined;
    },
  };
}

/**
 * The shared budget for this database: on by default for D1 and PostgreSQL, where several isolates
 * or processes serve one workspace, and off for SQLite and memory.
 */
export function sharedRequestBudget(
  db: SqlDatabase | undefined,
  shared: boolean | undefined,
): SharedRequestBudget | undefined {
  if (shared !== undefined && typeof shared !== "boolean")
    throw new AddonDefinitionError("requestBudget.shared must be true or false.");
  if (shared === true && !db)
    throw new AddonDefinitionError(
      "requestBudget.shared needs a database store: D1, PostgreSQL or SQLite.",
    );
  const on = shared ?? (db?.dialect === "d1" || db?.dialect === "postgres");
  return on && db ? sqlRequestBudget(db) : undefined;
}
