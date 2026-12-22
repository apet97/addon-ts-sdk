/** Tables that the kit keeps and cleans itself. */
const kitTable = /^clockify_/;
const installations = "clockify_installations";

/** The add-on's own tables: whether each has a workspace_id column, by which the kit deletes on removal. */
export async function addonTables(db) {
  const postgres = db.dialect === "postgres";
  const tables = await db.run({
    sql: postgres
      ? "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'"
      : "SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 7) <> 'sqlite_' AND substr(name, 1, 4) <> '_cf_'",
    params: [],
  });
  const found = [];
  for (const { name } of tables) {
    if (kitTable.test(String(name))) continue;
    const columns = await db.run({
      sql: postgres
        ? "SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ?"
        : `SELECT name FROM pragma_table_info('${String(name).replaceAll("'", "''")}')`,
      params: postgres ? [name] : [],
    });
    found.push({
      name: String(name),
      keyed: columns.some((column) => column.name === "workspace_id"),
    });
  }
  return found;
}

/**
 * Judge the removal by the rows of the workspace before and after it. A table that held none proves nothing: the
 * check says so when no table held one, and for each such table that the kit does not clean.
 */
export function cleanupCheck(before, after, tables) {
  const id = "lifecycle.cleanup";
  if (after.error)
    return {
      id,
      status: "fail",
      message: `The database's tables could not be read, so removal cannot be shown to delete the workspace's rows: ${after.error.message}`,
    };
  const left = Object.entries(after.counts).map(
    ([table, count]) => `${table} (${count} rows)`,
  );
  if (left.length)
    return {
      id,
      status: "fail",
      message: `Removal left the workspace's rows in ${left.join(", ")}.`,
    };
  const held = Object.keys(before.counts ?? {}).filter(
    (table) => table !== installations,
  );
  const own = tables.filter(({ name }) => !held.includes(name));
  const unseen =
    own.length === tables.length ? own : own.filter(({ keyed }) => !keyed);
  if (unseen.length)
    return {
      id,
      status: "warn",
      message: `Nothing shows that removal deletes the workspace's rows from ${unseen.map(({ name }) => name).join(", ")}: no row there named the workspace when the add-on was removed. Test the removal with a row in each.`,
    };
  return held.length
    ? {
        id,
        status: "pass",
        message:
          "Removal deletes every row that holds the workspace's ID, in every table.",
      }
    : {
        id,
        status: "skip",
        message: "The add-on has no table of its own.",
      };
}
