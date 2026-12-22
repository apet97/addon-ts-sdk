import { sql, type SqlDatabase } from "@apet97/clockify-addon-sdk/stores/sql";

export function database(db: SqlDatabase | undefined): SqlDatabase {
  if (!db) throw new Error("This add-on needs its SQL store.");
  return db;
}

interface Entry {
  readonly id: string;
  readonly userId: string;
  readonly timeInterval: {
    readonly start: string;
    readonly end?: string | null;
  };
}

/** Store the entry as given. The last write wins, also when it is an older version. */
export async function store(
  db: SqlDatabase,
  workspaceId: string,
  { id, userId, timeInterval: { start, end } }: Entry,
) {
  if (!end) return;
  const seconds = (Date.parse(end) - Date.parse(start)) / 1000;
  await db.run(
    sql(
      "INSERT INTO entries (workspace_id, id, user_id, seconds) VALUES (?, ?, ?, ?) ON CONFLICT (workspace_id, id) DO UPDATE SET seconds = excluded.seconds",
      [workspaceId, id, userId, seconds],
    ),
  );
}
