import { firstRow, sql, sqlInt, sqlText, type SqlDatabase } from "../stores/sql";
import { AddonDefinitionError } from "./common";

/**
 * The dispatch slots of one workspace, shared by every process and isolate that uses the same
 * database. `take` reserves the next slot and answers 0, or answers how many milliseconds to wait
 * before asking again.
 */
export interface SharedRequestBudget {
  take(workspaceId: string, intervalMs: number): Promise<number>;
}

/** The kit migration that creates the shared budget table (see kit.ts). */
export const REQUEST_BUDGET_TABLE_SQL = `CREATE TABLE IF NOT EXISTS clockify_addon_request_budget (
  workspace_id TEXT PRIMARY KEY,
  next_at BIGINT NOT NULL,
  holder TEXT NOT NULL
)`;

/**
 * A slot this much further ahead than one interval was reserved by a clock that runs ahead of this one, or before this
 * clock was set back.
 */
const CLOCK_AHEAD_MS = 1_000;

const TAKE = `INSERT INTO clockify_addon_request_budget (workspace_id, next_at, holder) VALUES (?, ?, ?)
  ON CONFLICT (workspace_id) DO UPDATE SET
    next_at = CASE WHEN clockify_addon_request_budget.next_at BETWEEN ? AND ? THEN clockify_addon_request_budget.next_at
      ELSE excluded.next_at END,
    holder = CASE WHEN clockify_addon_request_budget.next_at BETWEEN ? AND ? THEN clockify_addon_request_budget.holder
      ELSE excluded.holder END
  RETURNING next_at, holder`;

/**
 * One row per workspace holds the earliest time of the next dispatch, so slots are at least
 * `intervalMs` apart across every process. The reservation is one upsert, which PostgreSQL, SQLite
 * and D1 (one primary) each apply atomically, so two processes never take the same slot. The clock
 * is each process's wall clock: keep servers in sync to a few milliseconds. A clock that is behind
 * by more than a second does not wait for the slots of the others, which could stop its requests.
 */
export function sqlRequestBudget(
  db: SqlDatabase,
  now: () => number = Date.now,
): SharedRequestBudget {
  return {
    async take(workspaceId, intervalMs) {
      const time = now();
      const holder = crypto.randomUUID();
      const next = time + intervalMs;
      const taken = [time + 1, next + CLOCK_AHEAD_MS];
      const row = await firstRow(db, sql(TAKE, [workspaceId, next, holder, ...taken, ...taken]));
      if (!row) throw new Error("The request budget reservation returned no row.");
      if (sqlText(row.holder, "holder") === holder) return 0;
      return Math.max(1, sqlInt(row.next_at, "next_at") - time);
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
  now?: () => number,
): SharedRequestBudget | undefined {
  if (shared !== undefined && typeof shared !== "boolean")
    throw new AddonDefinitionError("requestBudget.shared must be true or false.");
  if (shared === true && !db)
    throw new AddonDefinitionError(
      "requestBudget.shared needs a database store: D1, PostgreSQL or SQLite.",
    );
  const on = shared ?? (db?.dialect === "d1" || db?.dialect === "postgres");
  return on && db ? sqlRequestBudget(db, now) : undefined;
}
