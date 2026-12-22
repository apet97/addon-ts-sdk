import {
  entryMilliseconds,
  hoursToMilliseconds,
} from "@apet97/clockify-addon-sdk/define";
import { sql, type SqlDatabase } from "@apet97/clockify-addon-sdk/stores/sql";

/** The tag the add-on puts on a long entry. */
export const TAG = "long-entry";

/** The time entry fields the add-on reads. */
export interface EntryFields {
  readonly id: string;
  readonly userId: string;
  readonly tagIds?: readonly string[] | null;
  readonly timeInterval?: {
    readonly start?: string | null;
    readonly end?: string | null;
  } | null;
}

export interface FlaggedEntry {
  readonly entryId: string;
  /** The person's name, or their user ID when no webhook named them. */
  readonly person: string;
  readonly start: string;
  readonly seconds: number;
}

export function database(db: SqlDatabase | undefined): SqlDatabase {
  if (!db) throw new Error("This add-on needs its SQL store.");
  return db;
}

/** The finished duration in seconds, or undefined while the timer runs. */
function secondsOf(entry: EntryFields): number | undefined {
  const start = entry.timeInterval?.start;
  const end = entry.timeInterval?.end;
  if (!start || !end) return undefined;
  return Math.round((Date.parse(end) - Date.parse(start)) / 1000);
}

/**
 * Whether a finished entry is longer than the threshold in hours. A running entry is never long. With a threshold of 0 no
 * entry is long: Clockify's settings form sends 0 for a field that an admin empties.
 */
export function isLong(entry: EntryFields, thresholdHours: number): boolean {
  return (
    thresholdHours > 0 &&
    !!entry.timeInterval?.end &&
    entryMilliseconds(entry) > hoursToMilliseconds(thresholdHours)
  );
}

/** List a flagged entry, or update its row. Safe to repeat. */
export async function remember(
  db: SqlDatabase,
  workspaceId: string,
  entry: EntryFields,
): Promise<void> {
  await db.run(
    sql(
      "INSERT INTO flagged_entries (workspace_id, entry_id, user_id, start_at, seconds) VALUES (?, ?, ?, ?, ?) ON CONFLICT (workspace_id, entry_id) DO UPDATE SET user_id = excluded.user_id, start_at = excluded.start_at, seconds = excluded.seconds",
      [
        workspaceId,
        entry.id,
        entry.userId,
        entry.timeInterval!.start!,
        secondsOf(entry)!,
      ],
    ),
  );
}

/** Show the name that a webhook gave a person on each of their flags. The ID tells people of the same name apart. */
export async function rename(
  db: SqlDatabase,
  workspaceId: string,
  userId: string,
  userName: string,
): Promise<void> {
  await db.run(
    sql(
      "UPDATE flagged_entries SET user_name = ? WHERE workspace_id = ? AND user_id = ?",
      [userName, workspaceId, userId],
    ),
  );
}

export async function forget(
  db: SqlDatabase,
  workspaceId: string,
  entryId: string,
): Promise<void> {
  await db.run(
    sql("DELETE FROM flagged_entries WHERE workspace_id = ? AND entry_id = ?", [
      workspaceId,
      entryId,
    ]),
  );
}

/** Monday 00:00 UTC of the week that holds `now`. */
export function weekStart(now: number): Date {
  const day = new Date(now);
  day.setUTCHours(0, 0, 0, 0);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day;
}

/** The flagged entries that start in the week (Monday to Sunday, UTC) that holds `now`, longest first. */
export async function flaggedThisWeek(
  db: SqlDatabase,
  workspaceId: string,
  now: number,
): Promise<FlaggedEntry[]> {
  const from = weekStart(now).getTime();
  const to = from + 7 * 86_400_000;
  const rows = await db.run(
    sql(
      "SELECT entry_id, user_id, user_name, start_at, seconds FROM flagged_entries WHERE workspace_id = ? ORDER BY seconds DESC, entry_id",
      [workspaceId],
    ),
  );
  return rows
    .map((row) => ({
      entryId: String(row.entry_id),
      person: String(row.user_name) || String(row.user_id),
      start: String(row.start_at),
      seconds: Number(row.seconds),
    }))
    .filter((entry) => {
      const start = Date.parse(entry.start);
      return start >= from && start < to;
    });
}
