import {
  firstRow,
  sql,
  sqlInt,
  type SqlDatabase,
} from "@apet97/clockify-addon-sdk/stores/sql";

export function database(db: SqlDatabase | undefined): SqlDatabase {
  if (!db) throw new Error("This add-on needs its SQL store.");
  return db;
}

/** Create the workspace's row once. A repeated installation keeps its minimum. No code reads the two backfill columns. */
export function open(
  db: SqlDatabase,
  workspaceId: string,
  name: string,
  minimumMinutes: number,
): Promise<unknown> {
  return db.run(
    sql(
      "INSERT INTO ledger_workspaces (workspace_id, name, active, minimum_minutes, backfilled_users, backfill_total) VALUES (?, ?, 1, ?, 0, 0) ON CONFLICT (workspace_id) DO UPDATE SET name = excluded.name, active = 1",
      [workspaceId, name, minimumMinutes],
    ),
  );
}

/**
 * The count and seconds of the finished entries that are not shorter than the minimum. The setting is any number, such
 * as 8.3. SQLite makes 498000.00000000006 of 60000 * 8.3, so the minimum is rounded to a millisecond.
 */
export async function totals(db: SqlDatabase, workspaceId: string) {
  const row = await firstRow(
    db,
    sql(
      `SELECT COUNT(*) AS entries, COALESCE(SUM(ended_at - started_at), 0) AS milliseconds FROM entries
       WHERE workspace_id = ? AND gone = 0 AND ended_at - started_at >=
         ROUND(60000 * COALESCE((SELECT minimum_minutes FROM ledger_workspaces WHERE workspace_id = ?), 0))`,
      [workspaceId, workspaceId],
    ),
  );
  return {
    seconds: sqlInt(row!.milliseconds, "milliseconds") / 1000,
    entries: sqlInt(row!.entries, "entries"),
  };
}

export function forget(db: SqlDatabase, workspaceId: string): Promise<unknown> {
  return db.run(
    sql("DELETE FROM ledger_workspaces WHERE workspace_id = ?", [workspaceId]),
  );
}
