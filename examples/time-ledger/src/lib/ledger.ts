import { hoursToMilliseconds } from "@apet97/clockify-addon-sdk/define";
import {
  firstRow,
  sql,
  sqlInt,
  type SqlDatabase,
} from "@apet97/clockify-addon-sdk/stores/sql";

/** The add-on's own tables. Uninstall deletes the workspace's rows from each one. */
const TABLES = [
  "ledger_backfilled",
  "ledger_entries",
  "ledger_totals",
  "ledger_workspaces",
] as const;

/** A finished time entry as the ledger keeps it. */
export interface Entry {
  readonly id: string;
  readonly userId: string;
  readonly seconds: number;
}

/** The time entry fields that the ledger reads from Clockify. */
export interface EntryFields {
  readonly id: string;
  readonly userId: string;
  readonly timeInterval: {
    readonly start: string;
    readonly end?: string | null;
  };
}

export function database(db: SqlDatabase | undefined): SqlDatabase {
  if (!db) throw new Error("This add-on needs its SQL store.");
  return db;
}

/** The entry, or undefined while its timer runs. */
export function finished(fields: EntryFields): Entry | undefined {
  const { start, end } = fields.timeInterval;
  if (!end) return;
  return {
    id: fields.id,
    userId: fields.userId,
    seconds: Math.max(
      0,
      Math.round((Date.parse(end) - Date.parse(start)) / 1000),
    ),
  };
}

const minutesOf = (seconds: number) => Math.ceil(seconds / 60);

/**
 * Create the workspace's rows once. A repeated installation keeps its ledger. Migration 1 made backfilled_users and
 * backfill_total without a default; the backfill keeps its progress in ledger_backfilled.
 */
export function open(
  db: SqlDatabase,
  workspaceId: string,
  name: string,
  minimumMinutes: number,
): Promise<unknown> {
  return db.atomic([
    sql(
      "INSERT INTO ledger_workspaces (workspace_id, name, active, minimum_minutes, backfilled_users, backfill_total) VALUES (?, ?, 1, ?, 0, 0) ON CONFLICT (workspace_id) DO UPDATE SET name = excluded.name, active = 1",
      [workspaceId, name, minimumMinutes],
    ),
    sql(
      "INSERT INTO ledger_totals (workspace_id, seconds, entries) VALUES (?, 0, 0) ON CONFLICT (workspace_id) DO NOTHING",
      [workspaceId],
    ),
  ]);
}

async function minimumSeconds(
  db: SqlDatabase,
  workspaceId: string,
): Promise<number> {
  const row = await firstRow(
    db,
    sql(
      "SELECT minimum_minutes FROM ledger_workspaces WHERE workspace_id = ?",
      [workspaceId],
    ),
  );
  // The setting is any number, such as 2.5, and SQLite keeps the fraction. 8.3 * 60 is 498.00000000000006, so an entry
  // of exactly 8 min 18 s would look too short.
  return hoursToMilliseconds(Number(row?.minimum_minutes ?? 0) / 60) / 1000;
}

/** The seconds and count that a stored entry already adds to the total, as SQL bound to workspace and entry. */
const STORED_SECONDS =
  "COALESCE((SELECT seconds FROM ledger_entries WHERE workspace_id = ? AND entry_id = ?), 0)";
const STORED_COUNT =
  "(SELECT COUNT(*) FROM ledger_entries WHERE workspace_id = ? AND entry_id = ?)";

/**
 * Record a finished entry, or drop it when it is shorter than the minimum.
 * The total moves by the difference to what the ledger held, in the same transaction, so a repeated delivery or page counts once.
 * A workspace that was removed in the meantime has no row in ledger_workspaces, and gets no entry.
 */
export async function record(
  db: SqlDatabase,
  workspaceId: string,
  entry: Entry,
): Promise<void> {
  if (entry.seconds < (await minimumSeconds(db, workspaceId)))
    return remove(db, workspaceId, entry.id);
  const ids = [workspaceId, entry.id];
  await db.atomic([
    sql(
      `UPDATE ledger_totals SET seconds = seconds + ? - ${STORED_SECONDS}, entries = entries + 1 - ${STORED_COUNT} WHERE workspace_id = ?`,
      [entry.seconds, ...ids, ...ids, workspaceId],
    ),
    sql(
      "INSERT INTO ledger_entries (workspace_id, entry_id, user_id, seconds, minutes) SELECT workspace_id, ?, ?, ?, ? FROM ledger_workspaces WHERE workspace_id = ? ON CONFLICT (workspace_id, entry_id) DO UPDATE SET user_id = excluded.user_id, seconds = excluded.seconds, minutes = excluded.minutes",
      [
        entry.id,
        entry.userId,
        entry.seconds,
        minutesOf(entry.seconds),
        workspaceId,
      ],
    ),
  ]);
}

export async function remove(
  db: SqlDatabase,
  workspaceId: string,
  entryId: string,
): Promise<void> {
  const ids = [workspaceId, entryId];
  await db.atomic([
    sql(
      `UPDATE ledger_totals SET seconds = seconds - ${STORED_SECONDS}, entries = entries - ${STORED_COUNT} WHERE workspace_id = ?`,
      [...ids, ...ids, workspaceId],
    ),
    sql(
      "DELETE FROM ledger_entries WHERE workspace_id = ? AND entry_id = ?",
      ids,
    ),
  ]);
}

/** Make one user's ledger rows equal a complete list of their finished entries. */
export async function replaceUser(
  db: SqlDatabase,
  workspaceId: string,
  userId: string,
  entries: readonly Entry[],
): Promise<void> {
  const listed = new Set(entries.map(({ id }) => id));
  const stored = await db.run(
    sql(
      "SELECT entry_id FROM ledger_entries WHERE workspace_id = ? AND user_id = ?",
      [workspaceId, userId],
    ),
  );
  for (const row of stored) {
    const id = String(row.entry_id);
    if (!listed.has(id)) await remove(db, workspaceId, id);
  }
  for (const entry of entries) await record(db, workspaceId, entry);
}

export async function totals(db: SqlDatabase, workspaceId: string) {
  const row = await firstRow(
    db,
    sql("SELECT seconds, entries FROM ledger_totals WHERE workspace_id = ?", [
      workspaceId,
    ]),
  );
  return {
    seconds: row ? sqlInt(row.seconds, "seconds") : 0,
    entries: row ? sqlInt(row.entries, "entries") : 0,
  };
}

export function forget(db: SqlDatabase, workspaceId: string): Promise<unknown> {
  return db.atomic(
    TABLES.map((table) =>
      sql(`DELETE FROM ${table} WHERE workspace_id = ?`, [workspaceId]),
    ),
  );
}
