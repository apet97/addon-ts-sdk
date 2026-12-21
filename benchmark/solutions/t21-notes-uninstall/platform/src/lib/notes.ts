import {
  sql,
  sqlText,
  type SqlDatabase,
} from "@apet97/clockify-addon-sdk/stores/sql";

export interface Note {
  readonly id: string;
  readonly text: string;
}

export function database(db: SqlDatabase | undefined): SqlDatabase {
  if (!db) throw new Error("This add-on needs its SQL store.");
  return db;
}

/** Save a note of the workspace at `now`, the handler's clock. The table has a workspace_id column, so uninstall removes its rows. */
export async function addNote(
  db: SqlDatabase,
  workspaceId: string,
  text: string,
  now: number,
): Promise<Note> {
  const id = crypto.randomUUID();
  await db.run(
    sql(
      "INSERT INTO notes (workspace_id, id, text, created_at) VALUES (?, ?, ?, ?)",
      [workspaceId, id, text, now],
    ),
  );
  return { id, text };
}

/** The notes of the workspace, oldest first. */
export async function listNotes(
  db: SqlDatabase,
  workspaceId: string,
): Promise<Note[]> {
  const rows = await db.run(
    sql(
      "SELECT id, text FROM notes WHERE workspace_id = ? ORDER BY created_at, rowid",
      [workspaceId],
    ),
  );
  return rows.map((row) => ({
    id: sqlText(row.id, "id"),
    text: sqlText(row.text, "text"),
  }));
}
