import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { checkAddonScopes, generateFromSpec, type AddonSpec } from "create-clockify-addon";
import { unscopedTable } from "../../create-clockify-addon/src/query-scope.mjs";

const modules = resolve(import.meta.dirname, "../../node_modules");
const spec = {
  specVersion: 2,
  key: "client-notes",
  name: "Client notes",
  runtime: "node",
  jobs: { send: { concurrency: "one-per-workspace" } },
  lifecycle: { deleted: {} },
  migrations: [
    {
      version: 1,
      statements: [
        "CREATE TABLE notes (workspace_id TEXT NOT NULL, id TEXT NOT NULL, text TEXT NOT NULL)",
        "CREATE TABLE budgets (workspace_id TEXT NOT NULL, id TEXT NOT NULL, hours INTEGER NOT NULL, PRIMARY KEY (workspace_id, id))",
        "CREATE TABLE currencies (code TEXT NOT NULL PRIMARY KEY, digits INTEGER NOT NULL)",
      ],
    },
  ],
};

const wrong = [
  'sql("SELECT text FROM notes")',
  'sql("SELECT text FROM notes WHERE id = ?", [id])',
  'sql("SELECT workspace_id, text FROM notes WHERE id = ?", [id])',
  "sql(`SELECT n.text FROM currencies c JOIN notes n ON n.id = c.code`)",
  'sql(NEWEST + " LIMIT 1")',
  '{ sql: "UPDATE notes SET text = ? WHERE id = ?", params: ["", id] }',
  'sql("DELETE FROM notes")',
  'sql(`delete from "notes" where ${BY_ID}`, [id])',
  // A join on the workspace keeps the workspaces apart and takes the rows of all of them.
  "sql(`SELECT n.text, b.hours FROM notes n JOIN budgets AS b ON b.workspace_id = n.workspace_id AND b.id = n.id`)",
  "sql(`SELECT n.text FROM notes n JOIN budgets b ON b.workspace_id = n.workspace_id WHERE b.hours > ?`, [id])",
  "sql(`SELECT text FROM notes JOIN budgets USING (workspace_id, id) WHERE hours > 1`)",
  "sql(`DELETE FROM notes WHERE NOT EXISTS (SELECT 1 FROM budgets b WHERE b.workspace_id = notes.workspace_id)`)",
  'sql("SELECT text FROM notes WHERE id = ? ORDER BY workspace_id", [id])',
  'sql("SELECT id, COUNT(*) FROM notes WHERE text <> ? GROUP BY lower(id), workspace_id LIMIT 9", [id])',
  'sql("DELETE FROM notes WHERE id = ? RETURNING workspace_id", [id])',
  "sql(`INSERT INTO budgets (workspace_id, id, hours) SELECT ?, id, COUNT(*) FROM notes GROUP BY id`, [id])",
  "sql(`INSERT INTO budgets (workspace_id, id, hours) SELECT ?, id, 1 FROM notes WHERE true ON CONFLICT (workspace_id, id) DO UPDATE SET hours = 2`, [id])",
  "sql(cut, [id])",
  "sql(longer)",
  "sql(replaced)",
  // Only some of the ways add the workspace.
  "sql(maybe, [id])",
  "sql(either, [id])",
  '(() => { const sql = "DELETE FROM notes WHERE id = ?"; return { sql, params: [id] }; })()',
];
const right = [
  'sql("SELECT text FROM notes WHERE workspace_id = ?", [id])',
  "sql(`SELECT text FROM notes WHERE ${OWN} AND id = ?`, [id, id])",
  "sql(`WITH own AS (SELECT * FROM notes WHERE workspace_id = ?) SELECT text FROM own`, [id])",
  'sql("INSERT INTO notes (workspace_id, id, text) VALUES (?, ?, ?)", [id, id, ""])',
  'sql("SELECT digits FROM currencies WHERE code = ?", [id])',
  "sql(`SELECT n.text FROM notes n JOIN budgets b ON b.workspace_id = n.workspace_id AND b.id = n.id WHERE n.workspace_id = ?`, [id])",
  "sql(`SELECT n.text FROM notes n JOIN budgets b ON b.id = n.id AND b.workspace_id = ? AND n.workspace_id = b.workspace_id`, [id])",
  "sql(`SELECT text FROM notes WHERE (workspace_id, id) IN ((?, ?)) ORDER BY workspace_id`, [id, id])",
  "sql(`SELECT text FROM notes WHERE workspace_id = CAST(? AS TEXT) GROUP BY workspace_id, text`, [id])",
  "sql(`WITH asked(workspace_id) AS (VALUES (?)) SELECT n.text FROM notes n JOIN asked a ON a.workspace_id = n.workspace_id`, [id])",
  "sql(`WITH asked(workspace_id) AS (VALUES (?)) SELECT text FROM notes JOIN asked USING (workspace_id)`, [id])",
  "sql(`INSERT INTO budgets (workspace_id, id, hours) SELECT ?, id, COUNT(*) FROM notes WHERE workspace_id = ? GROUP BY id`, [id, id])",
  "sql(`INSERT INTO budgets (workspace_id, id, hours) SELECT workspace_id, id, 1 FROM notes WHERE true ON CONFLICT DO NOTHING`)",
  "sql(`INSERT INTO notes (workspace_id, id, text) SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM notes WHERE workspace_id = ? AND id = ?)`, [id, id, id, id, id])",
  // The check does not see each part of these.
  'sql("SELECT text FROM notes WHERE " + condition, [id])',
  "sql(query, [id])",
  // A later step adds the workspace, or can.
  "sql(steps, [id])",
  'sql("SELECT text FROM notes" + where, [id])',
  "sql(open)",
  "sql(branches, [id])",
  "sql(chosen, [id])",
  '(() => { const sql = "DELETE FROM notes WHERE workspace_id = ?"; return { sql, params: [id] }; })()',
  "((sql: string) => ({ sql, params: [id] }))(query)",
  // No query, only a text about one.
  '{ sql: "", params: [], label: "Delete from notes" }',
];

it.each(["sqlite", "postgres"])(
  "finds a query in %s that takes the rows of every workspace",
  async (store) => {
    const directory = await mkdtemp(join(tmpdir(), "row-scope-"));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    await generateFromSpec({ directory, spec: { ...spec, store } as unknown as AddonSpec });
    await symlink(modules, join(directory, "node_modules"), "dir");
    const source = [
      'import { sql } from "@apet97/clockify-addon-sdk/stores/sql";',
      "",
      'const OWN = "workspace_id = ?";',
      'const BY_ID = "id = ?";',
      'const NEWEST = "SELECT text FROM notes ORDER BY id DESC";',
      "",
      'let cut = "SELECT text FROM notes WHERE id = ?";',
      'if (OWN) cut += " LIMIT 1";',
      'let longer = "SELECT text FROM notes";',
      'if (OWN) longer = longer + " LIMIT 1";',
      'let steps = "SELECT text FROM notes";',
      'if (OWN) steps += " JOIN currencies ON true";',
      'steps += " WHERE workspace_id = ?";',
      'let where = "";',
      'where = " WHERE workspace_id = ?";',
      'let replaced = "DELETE FROM notes WHERE workspace_id = ?";',
      'replaced = "DELETE FROM notes WHERE id = 1";',
      'let maybe = "SELECT text FROM notes";',
      'if (OWN) maybe += " WHERE workspace_id = ?";',
      "let either: string;",
      'if (OWN) either = "SELECT text FROM notes WHERE workspace_id = ?";',
      'else either = "SELECT text FROM notes WHERE id = ?";',
      'let branches = "SELECT text FROM notes";',
      'if (OWN) branches += " WHERE workspace_id = ? AND id = 1";',
      'else branches += " WHERE workspace_id = ?";',
      "let chosen: string;",
      'if (OWN) chosen = "SELECT id FROM notes";',
      'else chosen = "SELECT text FROM notes";',
      'chosen += " WHERE workspace_id = ?";',
      'let open = "SELECT text FROM notes";',
      "for (const name of process.argv) open += ` AND ${name} = 1`;",
      "",
      "export const all = (id: string, condition: string, query: string) => [",
      ...[...wrong, ...right].map((statement) => `  ${statement},`),
      "];",
      "",
    ];
    await mkdir(join(directory, "src/lib"), { recursive: true });
    await writeFile(join(directory, "src/lib/notes.ts"), source.join("\n"));
    const { findings } = await checkAddonScopes({ directory });
    const found = findings.filter(({ code }) => code === "E_ROWS_UNSCOPED");
    expect(found.map(({ at }) => source[Number(at?.split(":")[1]) - 1]?.trim())).toEqual(
      wrong.map((statement) => `${statement},`),
    );
    expect(found[0]?.message).toBe(
      "The query at src/lib/notes.ts:34 takes the rows of every workspace in notes, so one customer sees or changes the data of another. Add workspace_id = ? to its WHERE, and give it ctx.workspaceId. It must hold on both sides of an OR and in each part of a UNION.",
    );
  },
  300_000,
);

const scopedTables = new Set(["notes", "budgets"]);
/** Each of these reaches the rows of another customer, although its text names the workspace. */
const reaches = [
  "SELECT * FROM notes WHERE workspace_id = ? OR id = ?",
  "SELECT * FROM notes WHERE id = ? OR (workspace_id = ? AND text = ?)",
  "SELECT * FROM notes WHERE workspace_id = ? AND id = ? OR text = ?",
  "SELECT * FROM notes WHERE (workspace_id = ? OR id = ?) AND text = ?",
  "SELECT * FROM notes WHERE NOT (workspace_id = ? AND id = ?)",
  "SELECT * FROM notes n JOIN budgets b ON b.id = n.id OR b.workspace_id = ?",
  "SELECT * FROM notes WHERE workspace_id <> ? AND id = ?",
  "SELECT * FROM notes WHERE ? != workspace_id",
  "SELECT * FROM notes WHERE NOT workspace_id = ?",
  "SELECT * FROM notes WHERE workspace_id NOT IN (?, ?)",
  "DELETE FROM notes WHERE (workspace_id, id) NOT IN (VALUES (?, ?))",
  "SELECT * FROM notes WHERE workspace_id IS NOT NULL AND id = ?",
  "SELECT * FROM notes WHERE workspace_id IS DISTINCT FROM ?",
  "SELECT DISTINCT n.text FROM notes n, budgets b WHERE b.workspace_id = n.workspace_id",
  "SELECT 1 WHERE EXISTS (SELECT 1 FROM notes WHERE workspace_id = ? OR id = ?)",
  "SELECT digits FROM currencies WHERE code IN (SELECT text FROM notes WHERE workspace_id <> ?)",
  // The scope of another part of the query holds for that part alone.
  "SELECT id, (SELECT COUNT(*) FROM budgets WHERE workspace_id = ?) FROM notes",
  "SELECT id, (SELECT COUNT(*) FROM budgets WHERE workspace_id = ?) FROM notes WHERE text = ?",
  "SELECT (SELECT COUNT(*) FROM notes WHERE workspace_id = ?), (SELECT COUNT(*) FROM budgets)",
  "UPDATE notes SET text = (SELECT id FROM budgets WHERE workspace_id = ?) WHERE id = ?",
  "WITH own AS (SELECT * FROM budgets WHERE workspace_id = ?) SELECT * FROM notes",
  "SELECT id FROM notes WHERE workspace_id = ? UNION ALL SELECT id FROM budgets WHERE id = ?",
  "SELECT id FROM notes UNION SELECT id FROM budgets WHERE workspace_id = ?",
  "INSERT INTO budgets (workspace_id, id) SELECT ?, id FROM notes WHERE workspace_id = ? OR id = ? ON CONFLICT (workspace_id, id) DO NOTHING",
];
/** Each of these takes the rows of one workspace, or its text does not decide it. */
const keeps = [
  "SELECT * FROM notes WHERE workspace_id = ? AND (id = ? OR text = ?)",
  "SELECT * FROM notes WHERE (id = ? OR text = ?) AND workspace_id = ?",
  "SELECT * FROM notes WHERE (workspace_id = ? AND id = ?) OR (workspace_id = ? AND text = ?)",
  "SELECT * FROM notes WHERE workspace_id = ? AND id = ? OR workspace_id = ? AND text = ?",
  "SELECT * FROM notes WHERE workspace_id IN (?, ?) AND id <> ?",
  "SELECT * FROM notes WHERE workspace_id = ? AND id NOT IN (SELECT id FROM budgets WHERE workspace_id = ?)",
  "SELECT * FROM notes WHERE workspace_id = ? AND NOT (id = ? OR text = ?)",
  "SELECT * FROM notes WHERE NOT (workspace_id <> ? OR id = ?)",
  "SELECT * FROM notes WHERE workspace_id IS NOT NULL AND workspace_id = ?",
  "SELECT * FROM notes WHERE workspace_id IS NOT DISTINCT FROM ?",
  "SELECT * FROM notes WHERE ? = workspace_id AND text LIKE '%) OR (%' -- or id = 1",
  "SELECT * FROM notes WHERE workspace_id::text = $1 AND id = ANY($2)",
  "SELECT * FROM notes WHERE workspace_id = ? AND id BETWEEN ? AND ? AND CASE WHEN id = ? OR text = ? THEN 1 ELSE 0 END = 1",
  "SELECT * FROM notes WHERE workspace_id = (SELECT workspace_id FROM currencies WHERE code = ?)",
  "SELECT * FROM notes WHERE EXTRACT(YEAR FROM text) = ? AND workspace_id = ? ORDER BY text IS NULL OR id = ? LIMIT ?",
  "SELECT n.* FROM notes n JOIN budgets b ON b.workspace_id = n.workspace_id AND b.id = n.id WHERE n.workspace_id = ? AND (b.hours > ? OR n.text = ?)",
  "SELECT n.* FROM notes n LEFT JOIN budgets b USING (workspace_id, id) WHERE n.workspace_id = ?",
  "SELECT n.* FROM notes n, (SELECT CAST(? AS TEXT) AS workspace_id) w WHERE n.workspace_id = w.workspace_id",
  "WITH w AS (SELECT ? AS workspace_id) SELECT n.* FROM notes n JOIN w ON w.workspace_id = n.workspace_id WHERE n.id = ? OR n.text = ?",
  "WITH own AS (SELECT * FROM notes WHERE workspace_id = ?) SELECT * FROM own WHERE id = ? OR text = ?",
  "WITH every AS (SELECT * FROM notes) SELECT * FROM every WHERE workspace_id = ?",
  "WITH RECURSIVE tree AS (SELECT * FROM notes WHERE workspace_id = ? UNION ALL SELECT n.* FROM notes n JOIN tree ON n.text = tree.id) SELECT * FROM tree",
  "SELECT * FROM (SELECT id, workspace_id FROM notes UNION ALL SELECT id, workspace_id FROM budgets) x WHERE x.workspace_id = ?",
  "SELECT id FROM notes WHERE workspace_id = ? UNION SELECT id FROM budgets WHERE workspace_id = ? ORDER BY id",
  "(SELECT id FROM notes WHERE workspace_id = ?) EXCEPT (SELECT id FROM budgets WHERE hours > ?)",
  "SELECT (SELECT COUNT(*) FROM notes WHERE workspace_id = ?), (SELECT COUNT(*) FROM budgets WHERE workspace_id = ?)",
  "SELECT text, COUNT(*) FROM notes GROUP BY workspace_id, text HAVING workspace_id = ?",
  "UPDATE notes SET text = ? WHERE id = ? AND workspace_id = ? RETURNING id",
  "INSERT INTO notes (workspace_id, id) VALUES (?, ?) ON CONFLICT (workspace_id, id) DO UPDATE SET text = ? WHERE notes.text = ? OR notes.id = ?",
  "INSERT INTO budgets (workspace_id, id) SELECT ?, id FROM notes WHERE workspace_id = ? ON CONFLICT (workspace_id, id) DO NOTHING",
  "SELECT digits FROM currencies WHERE code IN (SELECT text FROM notes WHERE workspace_id = ?)",
  "SELECT o.id FROM own_notes o WHERE o.workspace_id = ? AND EXISTS (SELECT 1 FROM notes n WHERE n.id = o.id)",
  // A row without a workspace belongs to no customer.
  "SELECT * FROM notes WHERE workspace_id = ? OR workspace_id IS NULL",
  // The value that the query gets decides.
  "SELECT * FROM notes WHERE (? IS NULL OR workspace_id = ?)",
  // An ID that no two customers share chooses the rows of one, and the text does not tell whether this one is such an ID.
  "DELETE FROM budgets WHERE id IN (SELECT id FROM notes WHERE workspace_id = ?)",
  "SELECT * FROM budgets b WHERE EXISTS (SELECT 1 FROM notes n WHERE n.workspace_id = ? AND n.id = b.id)",
  "WITH own AS (SELECT * FROM notes WHERE workspace_id = ?) SELECT b.* FROM budgets b JOIN own ON own.id = b.id",
  // The reader does not know this syntax.
  "SELECT * FROM notes WHERE workspace_id = ? OR (id = ?",
  "SELECT * FROM notes WHERE COALESCE(workspace_id, ?) = ?",
];

it.each(reaches)("tells that this query reaches another customer: %s", (query) => {
  expect(unscopedTable(query, scopedTables)).toMatch(/^(?:notes|budgets)$/);
});

it.each(keeps)("has nothing against this query: %s", (query) => {
  expect(unscopedTable(query, scopedTables)).toBeUndefined();
});

const inside = [
  "sql(`SELECT text FROM notes WHERE workspace_id = ? AND text LIKE '%${ctx.query.find}%'`, [id])",
  'sql("SELECT text FROM notes WHERE workspace_id = \'" + id + "\'")',
  'sql(`SELECT text FROM notes WHERE workspace_id = ? ORDER BY ${ctx.query.sort ?? "id"}`, [id])',
  "sql(`SELECT text FROM notes WHERE workspace_id = ? ORDER BY ${sort}`, [id])",
  "sql(`SELECT text FROM notes WHERE workspace_id = ? AND id = ${String(query.id)}`, [id])",
  "{ sql: `DELETE FROM notes WHERE workspace_id = ? AND id = ${form(ctx.body).id}`, params: [id] }",
  "sql(`INSERT INTO notes (workspace_id, id, text) VALUES (?, ?, '${ctx.params.text.trim()}')`, [id, id])",
  "sql(`SELECT text FROM notes WHERE workspace_id = ? AND id = ${ctx.params.id}`, [id])",
  "sql(`SELECT text FROM notes WHERE workspace_id = ? AND id = ${ctx.payload.id}`, [id])",
  "sql(`SELECT text FROM notes WHERE workspace_id = ? AND id = ${ctx.request.url}`, [id])",
  "sql(steps, [id])",
  "(() => { const sql = `DELETE FROM notes WHERE workspace_id = ? AND id = ${ctx.query.id}`; return { sql, params: [id] }; })()",
];
const apart = [
  'sql("SELECT text FROM notes WHERE workspace_id = ? AND text LIKE ?", [id, `%${ctx.query.find}%`])',
  'sql(`SELECT text FROM notes WHERE workspace_id = ? AND id IN (${ids.map(() => "?").join()})`, [id, ...ids])',
  'sql(`SELECT text FROM notes WHERE workspace_id = ? ORDER BY ${ORDERS[ctx.query.sort] ?? "id"}`, [id])',
  "sql(`SELECT text FROM notes WHERE workspace_id = ? AND text <> '' ORDER BY ${order}`, [id])",
  "sql(`SELECT text FROM notes WHERE workspace_id = ? AND text <> '' LIMIT ${ids.length}`, [id])",
  'sql(`SELECT text FROM notes WHERE workspace_id = ? AND text = \'${ctx.query.kind === "a" ? "a" : "b"}\'`, [id])',
  "sql(tested, [id])",
  '(() => { const sql = "DELETE FROM notes WHERE workspace_id = ? AND id = ?"; return { sql, params: [id, ctx.query.id] }; })()',
];

it("finds a query that has a value of a request in its text", async () => {
  const directory = await mkdtemp(join(tmpdir(), "row-scope-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await generateFromSpec({ directory, spec: { ...spec, store: "sqlite" } as unknown as AddonSpec });
  await symlink(modules, join(directory, "node_modules"), "dir");
  const source = [
    'import { sql } from "@apet97/clockify-addon-sdk/stores/sql";',
    "",
    "type Texts = Record<string, string>;",
    'const ORDERS: Texts = { newest: "id DESC" };',
    "const form = (body: unknown) => body as { id: string };",
    "",
    "export function all(ctx: { query: Texts; params: Texts; payload: Texts; request: Request; body: unknown }, id: string, order: string) {",
    "  const { query } = ctx;",
    "  const { sort } = ctx.query;",
    '  const ids = ctx.query.ids.split(",");',
    '  let steps = "SELECT text FROM notes WHERE workspace_id = ?";',
    '  steps += " ORDER BY " + ctx.query.sort;',
    '  let tested = "SELECT text FROM notes WHERE workspace_id = ?";',
    '  if (sort === "id") tested += " ORDER BY " + sort;',
    "  return [",
    ...[...inside, ...apart].map((statement) => `    ${statement},`),
    "  ];",
    "}",
    "",
  ];
  await mkdir(join(directory, "src/lib"), { recursive: true });
  await writeFile(join(directory, "src/lib/notes.ts"), source.join("\n"));
  const { findings } = await checkAddonScopes({ directory });
  const found = findings.filter(({ code }) => code === "E_SQL_VALUE");
  expect(found.map(({ at }) => source[Number(at?.split(":")[1]) - 1]?.trim())).toEqual(
    inside.map((statement) => `${statement},`),
  );
  expect(found[0]?.message).toBe(
    'The query at src/lib/notes.ts:16 has a value in its text, so the person who enters the value can change the query and read or delete the rows of every customer. Write ? in the query and give the value in the list of parameters: sql("… WHERE id = ?", [value]). Take the name of a column from a list in your code.',
  );
}, 300_000);
