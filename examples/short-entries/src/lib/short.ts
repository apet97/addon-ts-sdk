import { sql, type SqlDatabase } from "@apet97/clockify-addon-sdk/stores/sql";

/** The time entry fields read from a webhook payload. */
export interface EntryFields {
  readonly id: string;
  readonly userId: string;
  readonly timeInterval?: {
    readonly start: string;
    readonly end?: string | null;
  };
}

export interface ShortEntry {
  readonly entryId: string;
  readonly userId: string;
  readonly seconds: number;
}

export function database(db: SqlDatabase | undefined): SqlDatabase {
  if (!db) throw new Error("This add-on needs its SQL store.");
  return db;
}

/** The finished duration in seconds, or undefined while the timer runs. */
export function secondsOf(entry: EntryFields): number | undefined {
  const interval = entry.timeInterval;
  if (!interval?.end) return undefined;
  return Math.max(
    0,
    Math.round((Date.parse(interval.end) - Date.parse(interval.start)) / 1000),
  );
}

/** Keep the length of a finished entry, and forget a running one. Safe to repeat. */
export async function record(
  db: SqlDatabase,
  workspaceId: string,
  entry: EntryFields,
): Promise<void> {
  const seconds = secondsOf(entry);
  if (seconds === undefined) return forget(db, workspaceId, entry.id);
  await db.run(
    sql(
      "INSERT INTO entry_lengths (workspace_id, entry_id, user_id, seconds) VALUES (?, ?, ?, ?) ON CONFLICT (workspace_id, entry_id) DO UPDATE SET user_id = excluded.user_id, seconds = excluded.seconds",
      [workspaceId, entry.id, entry.userId, seconds],
    ),
  );
}

export async function forget(
  db: SqlDatabase,
  workspaceId: string,
  entryId: string,
): Promise<void> {
  await db.run(
    sql("DELETE FROM entry_lengths WHERE workspace_id = ? AND entry_id = ?", [
      workspaceId,
      entryId,
    ]),
  );
}

/** The finished entries shorter than the minimum, shortest first. */
export async function shortEntries(
  db: SqlDatabase,
  workspaceId: string,
  minimumMinutes: number,
): Promise<ShortEntry[]> {
  const rows = await db.run(
    sql(
      "SELECT entry_id, user_id, seconds FROM entry_lengths WHERE workspace_id = ? AND seconds < ? ORDER BY seconds, entry_id",
      [workspaceId, minimumMinutes * 60],
    ),
  );
  return rows.map((row) => ({
    entryId: String(row.entry_id),
    userId: String(row.user_id),
    seconds: Number(row.seconds),
  }));
}
