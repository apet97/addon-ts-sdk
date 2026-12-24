/** The tables that an add-on stores, and whether each has the workspace_id column that uninstall deletes by. */

/** The migrations in the order in which they run, with the statements of the spec's own store. */
export function ownMigrations({ store, migrations = [] }) {
  return migrations
    .toSorted((a, b) => a.version - b.version)
    .map(({ version, statements }) => ({
      version,
      statements: statements.map((statement) =>
        typeof statement === "string"
          ? statement
          : (statement.sql ?? statement[store]),
      ),
    }));
}

/** Run the statements on an empty SQLite database and read its tables. Undefined when a statement fails. */
function readDatabase(statements, installations) {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(installations);
    for (const statement of statements) db.exec(statement);
    return new Map(
      db
        .prepare(
          `SELECT t.name, EXISTS (SELECT 1 FROM pragma_table_info(t.name) c WHERE c.name = 'workspace_id') AS scoped
           FROM sqlite_master t
           WHERE t.type = 'table' AND t.name NOT LIKE 'sqlite!_%' ESCAPE '!' AND t.name <> 'clockify_installations'
           ORDER BY t.rowid`,
        )
        .all()
        .map(({ name, scoped }) => [name, scoped === 1]),
    );
  } catch {
    return undefined;
  } finally {
    db.close();
  }
}

const name = String.raw`((?:"[^"]+"|[\w$]+)(?:\s*\.\s*(?:"[^"]+"|[\w$]+))?)`;
const column = String.raw`"?workspace_id"?(?![\w$])`;
const create = new RegExp(
  String.raw`^\s*CREATE\s+(?:UNLOGGED\s+)?TABLE\s+(IF\s+NOT\s+EXISTS\s+)?${name}([\s\S]*)`,
  "i",
);
const alter = new RegExp(
  String.raw`^\s*ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${name}([\s\S]*)`,
  "i",
);
const like = new RegExp(String.raw`(?:^|,)\s*LIKE\s+${name}`, "i");
const renamed = new RegExp(String.raw`^\s*RENAME\s+TO\s+${name}`, "i");
const drop =
  /^\s*DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([\s\S]*?)(?:\s+(?:CASCADE|RESTRICT))?\s*;?\s*$/i;
const added = new RegExp(
  String.raw`\b(?:ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?|\sTO\s+)${column}`,
  "i",
);
const removed = new RegExp(
  String.raw`\b(?:DROP|RENAME)\s+(?:COLUMN\s+)?(?:IF\s+EXISTS\s+)?${column}`,
  "i",
);
/** A name without its schema, in the case in which PostgreSQL stores it. */
const plain = (text) => {
  const last = text.split(".").at(-1).trim();
  return last.startsWith('"') ? last.slice(1, -1) : last.toLowerCase();
};
/** A statement without its comments and texts. */
const bare = (text) =>
  text.replace(
    /"[^"]*"|'(?:[^']|'')*'|(\$\w*\$)[\s\S]*?\1|--[^\n]*|\/\*[\s\S]*?\*\//g,
    (part) => (part.startsWith('"') ? part : part.startsWith("'") ? "''" : " "),
  );

/** A text with each part in brackets as a number, and the parts. */
function folded(text) {
  const parts = [];
  for (let last; last !== text;) {
    last = text;
    text = text.replace(
      /\(([^()]*)\)/g,
      (_, part) => `\u0001${parts.push(part) - 1}\u0002`,
    );
  }
  return { text, parts };
}
const part = String.raw`\u0001(\d+)\u0002`;
const source = new RegExp(
  String.raw`^\s*(?:LATERAL\s+|ONLY\s+)?(?:${part}|${name})(?:\s+(?:AS\s+)?("[^"]+"|[\w$]+))?`,
  "i",
);
const withQuery = new RegExp(
  String.raw`^\s*(?:WITH\s+(?:RECURSIVE\s+)?|,\s*)("[^"]+"|[\w$]+)\s*(?:${part})?\s*AS\s+(?:(?:NOT\s+)?MATERIALIZED\s+)?${part}`,
  "i",
);
const lastColumn = new RegExp(String.raw`(?:^|[\s.])${column}\s*$`, "i");

/** Whether a query gives a workspace_id: its select list names it, or takes each column of a table that has one. */
function selects({ text, parts }, tables) {
  const inside = (index, known) =>
    selects({ text: parts[index], parts }, known);
  const known = new Map(tables);
  for (let found; (found = withQuery.exec(text));) {
    const [whole, called, columns, body] = found;
    known.set(
      plain(called),
      columns === undefined
        ? inside(body, known)
        : new RegExp(column, "i").test(parts[columns]),
    );
    text = text.slice(whole.length);
  }
  const [, only] = new RegExp(String.raw`^\s*${part}`).exec(text) ?? [];
  if (only !== undefined) return inside(only, known);
  const [, whole] =
    new RegExp(String.raw`^\s*TABLE\s+(?:ONLY\s+)?${name}`, "i").exec(text) ??
    [];
  if (whole) return known.get(plain(whole)) === true;
  // The first query of a UNION names the columns.
  const [first] = text.split(/\b(?:UNION|INTERSECT|EXCEPT)\b/i);
  const [, list, from = ""] =
    /^\s*SELECT\b([\s\S]*?)(?:\bFROM\b([\s\S]*))?$/i.exec(first) ?? [];
  if (list === undefined) return false;
  const sources = from
    .split(/\b(?:WHERE|GROUP|HAVING|WINDOW|ORDER|LIMIT|OFFSET|FETCH|FOR)\b/i)[0]
    .split(/,|\b(?:(?:NATURAL|LEFT|RIGHT|FULL|INNER|OUTER|CROSS)\s+)*JOIN\b/i)
    .flatMap((text) => {
      const [, index, table, alias] = source.exec(text) ?? [];
      if (index === undefined && !table) return [];
      const other = alias && !/^(?:ON|USING)$/i.test(alias) && alias;
      return {
        called: plain(other || table || ""),
        scoped:
          index === undefined
            ? known.get(plain(table)) === true
            : inside(index, known),
      };
    });
  return list.split(",").some((item) => {
    const [, of] = /(?:^|\s)(?:((?:"[^"]+"|[\w$]+))\s*\.\s*)?\*\s*$/.exec(
      item,
    ) ?? [item, false];
    if (of === false) return lastColumn.test(item);
    return sources.some(
      ({ called, scoped }) => scoped && (!of || called === plain(of)),
    );
  });
}

/** Whether a new table has a workspace_id. A key or a reference that names one in its column list is no column. */
function declares(rest, tables) {
  const { text, parts } = folded(rest);
  const [, index] = new RegExp(String.raw`^\s*${part}`).exec(text) ?? [];
  // Without a list, the columns come from a query, or from another table as in PARTITION OF.
  if (index === undefined) {
    const [, query] = /\bAS\b([\s\S]*)$/i.exec(text) ?? [];
    return query === undefined
      ? new RegExp(column, "i").test(rest)
      : selects({ text: query, parts }, tables);
  }
  const flat = parts[index];
  const [, copied] = like.exec(flat) ?? [];
  return (
    (copied !== undefined && tables.get(plain(copied)) === true) ||
    new RegExp(String.raw`(?:^|,)\s*${column}`, "i").test(flat)
  );
}

/** Read the tables from the text of the statements. */
function readStatements(statements) {
  const tables = new Map();
  for (const text of statements.map(bare)) {
    const [, once, made, rest] = create.exec(text) ?? [];
    if (made && !(once && tables.has(plain(made))))
      tables.set(plain(made), declares(rest, tables));
    for (const gone of drop.exec(text)?.[1].split(",") ?? [])
      tables.delete(plain(gone.trim()));
    const [, changed, action] = alter.exec(text) ?? [];
    const table = changed && plain(changed);
    if (!tables.has(table)) continue;
    const [, next] = renamed.exec(action) ?? [];
    if (next) {
      tables.set(plain(next), tables.get(table));
      tables.delete(table);
    } else if (added.test(action)) tables.set(table, true);
    else if (removed.test(action)) tables.set(table, false);
  }
  return tables;
}

/** Each table that a migration creates, also one that a later migration drops, with the first version that does. */
export function createdTables(spec) {
  const tables = new Map();
  for (const { version, statements } of ownMigrations(spec))
    for (const statement of statements) {
      const [, , made] = create.exec(bare(statement)) ?? [];
      if (made && !tables.has(plain(made))) tables.set(plain(made), version);
    }
  return tables;
}

const typed =
  /(?:^\s*\(|,|\bADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?)\s*("[^"]+"|[\w$]+)\s+([a-z]\w*)/gi;
const wholeType = /^(?:(?:BIG|SMALL)?(?:INT|SERIAL)|INTEGER|INT[248])$/i;

/** The names of the columns that hold whole numbers in each table that has them. */
export function wholeColumns(spec) {
  const found = new Map();
  for (const { statements } of ownMigrations(spec))
    for (const text of statements.map(bare)) {
      const columns = (create.exec(text) ?? alter.exec(text))?.at(-1) ?? "";
      for (const [, column, type] of columns.matchAll(typed))
        found.set(
          plain(column),
          wholeType.test(type) && found.get(plain(column)) !== false,
        );
    }
  return new Set([...found.keys()].filter((column) => found.get(column)));
}

/**
 * Each table that the add-on stores, with whether it has a workspace_id column: those of its projections (`kept`),
 * then those that the migrations leave. SQLite answers for sqlite and d1. PostgreSQL needs a server, and a proposal
 * must read the same on each machine, so its statements are read as text.
 */
export function storedTables(spec, installations, kept = []) {
  const statements = [
    ...kept.flatMap((projection) => projection.statements),
    ...ownMigrations(spec).flatMap((item) => item.statements),
  ];
  if (!statements.length) return new Map();
  return (
    (spec.store !== "postgres" && readDatabase(statements, installations)) ||
    readStatements(statements)
  );
}

/** Give each empty table one row, as the tables of an installation have. A table that takes none stays empty. */
function fill(db) {
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite!_%' ESCAPE '!'",
    )
    .all();
  for (const { name } of tables)
    try {
      const table = `"${name.replaceAll('"', '""')}"`;
      const columns = db
        .prepare(
          "SELECT name, type FROM pragma_table_xinfo(?) WHERE hidden = 0",
        )
        .all(name);
      const names = columns.map(
        (item) => `"${item.name.replaceAll('"', '""')}"`,
      );
      db.prepare(
        `INSERT INTO ${table} (${names.join(", ")}) SELECT ${names.map(() => "?").join(", ")} WHERE NOT EXISTS (SELECT 1 FROM ${table})`,
      ).run(
        ...columns.map(({ type }) => (/CHAR|CLOB|TEXT/i.test(type) ? "x" : 1)),
      );
    } catch {
      continue;
    }
}

/** Run each version on tables with a row and find the first statement that such a row stops. */
function stoppedInSqlite(migrations, installations) {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const db = new DatabaseSync(":memory:");
  try {
    // The row has values of its own, so only a missing value counts.
    db.exec(
      `PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON; ${installations}`,
    );
    for (const { version, statements } of migrations) {
      fill(db);
      for (const [index, text] of statements.entries())
        try {
          db.exec(text);
        } catch ({ message }) {
          const [, changed, action = ""] = alter.exec(bare(text)) ?? [];
          if (changed && /^Cannot add a NOT NULL column/.test(message))
            return {
              version,
              index,
              table: plain(changed),
              column: columnOf(action),
            };
          const [, table, column] =
            /^NOT NULL constraint failed: (.+)\.(.+)$/.exec(message) ?? [];
          // When the statement names the column, its value comes from the row, and this one is not a real row.
          const words = text.toLowerCase().match(/[\w$]+/g) ?? [];
          if (column && !words.includes(column.toLowerCase()))
            return { version, index, table, column };
        }
    }
  } finally {
    db.close();
  }
}

const addition = new RegExp(
  String.raw`^\s*ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?${name}([\s\S]*)`,
  "i",
);
const columnOf = (action) => plain(addition.exec(action)?.[1] ?? "");

/** PostgreSQL needs a server, so its statements are read as text: a new required column without a value. */
function stoppedInText(migrations) {
  const before = [];
  for (const { version, statements } of migrations) {
    const filled = readStatements(before);
    for (const [index, text] of statements.map(bare).entries()) {
      const [, emptied] =
        /^\s*(?:DELETE\s+FROM|TRUNCATE(?:\s+TABLE)?)\s+([\w$".]+)\s*;?\s*$/i.exec(
          text,
        ) ?? [];
      if (emptied) filled.delete(plain(emptied));
      const [, changed, action = ""] = alter.exec(text) ?? [];
      if (!changed || !filled.has(plain(changed))) continue;
      // A comma inside of brackets belongs to a type or a check.
      for (const part of action.split(/,(?![^(]*\))/)) {
        const [, column, rest] = addition.exec(part) ?? [];
        if (
          column &&
          !/^(?:CONSTRAINT|CHECK|UNIQUE|PRIMARY|FOREIGN|EXCLUDE)$/i.test(
            column,
          ) &&
          /\bNOT\s+NULL\b/i.test(rest) &&
          !/\b(?:DEFAULT|GENERATED|(?:BIG|SMALL)?SERIAL)\b/i.test(rest)
        )
          return {
            version,
            index,
            table: plain(changed),
            column: plain(column),
          };
      }
    }
    before.push(...statements);
  }
}

/**
 * The first statement that passes on the empty tables of a test and fails on the rows of an installation: it adds a
 * column that must have a value, and gives those rows none. The new release then starts for nobody.
 */
export function stoppedByRows(spec, installations) {
  const migrations = ownMigrations(spec);
  if (migrations.length < 2) return;
  return spec.store === "postgres"
    ? stoppedInText(migrations)
    : stoppedInSqlite(migrations, installations);
}
