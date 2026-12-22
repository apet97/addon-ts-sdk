import {
  sql,
  sqlInt,
  sqlText,
  type SqlDatabase,
} from "@apet97/clockify-addon-sdk/stores/sql";

export function database(db: SqlDatabase | undefined): SqlDatabase {
  if (!db) throw new Error("This add-on needs its SQL store.");
  return db;
}

/** Count a created entry for its user. Safe to repeat: an entry is counted once. */
export async function count(
  db: SqlDatabase,
  workspaceId: string,
  entryId: string,
  userId: string,
): Promise<void> {
  await db.run(
    sql(
      "INSERT INTO counted_entries (workspace_id, entry_id, user_id) VALUES (?, ?, ?) ON CONFLICT (workspace_id, entry_id) DO NOTHING",
      [workspaceId, entryId, userId],
    ),
  );
}

/** Stop counting a deleted entry. Safe to repeat. */
export async function forget(
  db: SqlDatabase,
  workspaceId: string,
  entryId: string,
): Promise<void> {
  await db.run(
    sql("DELETE FROM counted_entries WHERE workspace_id = ? AND entry_id = ?", [
      workspaceId,
      entryId,
    ]),
  );
}

/** The number of counted entries of each user who has one. */
export async function countsByUser(
  db: SqlDatabase,
  workspaceId: string,
): Promise<Record<string, number>> {
  const rows = await db.run(
    sql(
      "SELECT user_id, CAST(COUNT(*) AS INTEGER) AS entries FROM counted_entries WHERE workspace_id = ? GROUP BY user_id ORDER BY user_id",
      [workspaceId],
    ),
  );
  return Object.fromEntries(
    rows.map((row) => [
      sqlText(row.user_id, "user_id"),
      sqlInt(row.entries, "entries"),
    ]),
  );
}
