import { hoursToMilliseconds } from "@apet97/clockify-addon-sdk/define";
import { sql, type SqlDatabase } from "@apet97/clockify-addon-sdk/stores/sql";

/** The time entry fields that the add-on reads from Clockify. */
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
  /** The person's name, or their user ID when no webhook named them. */
  readonly person: string;
  readonly seconds: number;
}

export function database(db: SqlDatabase | undefined): SqlDatabase {
  if (!db) throw new Error("This add-on needs its SQL store.");
  return db;
}

/** The finished duration in seconds, or undefined while the timer runs. */
function secondsOf(entry: EntryFields): number | undefined {
  const interval = entry.timeInterval;
  if (!interval?.end) return undefined;
  return Math.max(
    0,
    Math.round((Date.parse(interval.end) - Date.parse(interval.start)) / 1000),
  );
}

/** Keep the length of a finished entry, and forget a running one. Without a name, the stored name stays. Safe to repeat. */
export async function record(
  db: SqlDatabase,
  workspaceId: string,
  entry: EntryFields,
  userName = "",
): Promise<void> {
  const seconds = secondsOf(entry);
  if (seconds === undefined) return forget(db, workspaceId, entry.id);
  await db.run(
    sql(
      "INSERT INTO entry_lengths (workspace_id, entry_id, user_id, user_name, seconds) VALUES (?, ?, ?, ?, ?) ON CONFLICT (workspace_id, entry_id) DO UPDATE SET user_id = excluded.user_id, user_name = CASE WHEN excluded.user_name = '' THEN entry_lengths.user_name ELSE excluded.user_name END, seconds = excluded.seconds",
      [workspaceId, entry.id, entry.userId, userName, seconds],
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

/** The finished entries shorter than the minimum, shortest first: at most `limit` of them, and how many there are. */
export async function shortEntries(
  db: SqlDatabase,
  workspaceId: string,
  minimumMinutes: number,
  limit: number,
): Promise<{ entries: ShortEntry[]; total: number }> {
  // 8.3 * 60 is 498.00000000000006, so an entry of exactly 8 min 18 s would look too short.
  const minimumSeconds = hoursToMilliseconds(minimumMinutes / 60) / 1000;
  const rows = await db.run(
    sql(
      "SELECT entry_id, user_id, user_name, seconds, COUNT(*) OVER () AS total FROM entry_lengths WHERE workspace_id = ? AND seconds < ? ORDER BY seconds, entry_id LIMIT ?",
      [workspaceId, minimumSeconds, limit],
    ),
  );
  return {
    entries: rows.map((row) => ({
      entryId: String(row.entry_id),
      person: String(row.user_name) || String(row.user_id),
      seconds: Number(row.seconds),
    })),
    total: Number(rows[0]?.total ?? 0),
  };
}
