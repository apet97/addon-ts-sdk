/** Tables that the kit keeps and cleans itself. */
const kitTable = /^clockify_/;
const installations = "clockify_installations";

async function tableNames(db) {
  const tables = await db.run({
    sql:
      db.dialect === "postgres"
        ? "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'"
        : "SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 7) <> 'sqlite_' AND substr(name, 1, 4) <> '_cf_'",
    params: [],
  });
  return tables.map(({ name }) => String(name));
}

/** The names of the add-on's own tables. */
export const addonTables = async (db) =>
  (await tableNames(db)).filter((name) => !kitTable.test(name));

/** Every table with its rows as text, the kit's tables included: a handler may copy a secret anywhere. */
export async function tableTexts(db) {
  const texts = [];
  for (const name of await tableNames(db)) {
    const rows = await db.run({
      sql: `SELECT * FROM "${name.replaceAll('"', '""')}"`,
      params: [],
    });
    texts.push([
      name,
      JSON.stringify(rows, (_, value) =>
        typeof value === "bigint" ? String(value) : value,
      ),
    ]);
  }
  return texts;
}

/**
 * Judge the removal by the rows of the workspace before and after it. A table that held none proves nothing, so the
 * check names it, unless a removal in a test of the project deleted rows from it.
 */
export function cleanupCheck(found, tests) {
  const { before, after, tables } = found;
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
  const emptied = (tests?.table ?? []).map(({ name }) => name);
  const empty = tables.filter((name) => !held.includes(name));
  const unseen = empty.filter((name) => !emptied.includes(name));
  if (unseen.length)
    return {
      id,
      status: "warn",
      message: `Nothing shows that removal deletes the workspace's rows from ${unseen.join(", ")}: no row there named the workspace when the add-on was removed. Test the removal with a row in each.`,
      found,
    };
  return held.length || empty.length
    ? {
        id,
        status: "pass",
        message: `Removal deletes every row that holds the workspace's ID, in every table${empty.length ? `, in these only in the project's own tests: ${empty.join(", ")}` : ""}.`,
      }
    : {
        id,
        status: "skip",
        message: "The add-on has no table of its own.",
      };
}
