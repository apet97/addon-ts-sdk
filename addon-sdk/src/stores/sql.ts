import { singleStatement, withoutLayout } from "./statement";

export type SqlDialect = "sqlite" | "postgres" | "d1";

export type SqlValue = string | number | null;

export type SqlRow = Readonly<Record<string, SqlValue | bigint | boolean>>;

export interface SqlStatement {
  readonly sql: string;
  readonly params: readonly SqlValue[];
}

export interface SqlMigration {
  readonly version: number;
  readonly description?: string;
  readonly statements: readonly (string | SqlStatement | Readonly<Record<SqlDialect, string>>)[];
}

export interface MigrateOptions {
  readonly namespace: string;
  readonly migrations: readonly SqlMigration[];
  readonly now?: () => number;
  /**
   * The statements of a version may differ from the ones that ran. Only for a table whose declaration can change
   * while another migration alters the table.
   */
  readonly statementsMayChange?: boolean;
}

export interface SqlDatabase {
  readonly dialect: SqlDialect;
  run(statement: SqlStatement): Promise<readonly SqlRow[]>;
  atomic(statements: readonly SqlStatement[]): Promise<readonly (readonly SqlRow[])[]>;
  /**
   * How many queries this object has sent; a transaction is one. A database whose host limits the queries of one
   * invocation has it, as D1 does in a Worker. The kit's jobs then stop before the limit and go on in a later run.
   */
  readonly queries?: () => number;
  withMigrationLock?(
    namespace: string,
    fn: (lockedDb: SqlDatabase) => Promise<void>,
  ): Promise<void>;
  close?(): Promise<void> | void;
}

export const CLOCKIFY_SDK_NAMESPACE = "clockify-sdk";
export const CLOCKIFY_JOBS_NAMESPACE = "clockify-sdk-jobs";

const MAX_MIGRATION_VERSION = 2147483647;

export const CLOCKIFY_MIGRATIONS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS clockify_migrations (
  namespace TEXT NOT NULL,
  version INTEGER NOT NULL,
  applied_at BIGINT NOT NULL,
  PRIMARY KEY (namespace, version)
)`;

/** The digest of the statements that each version ran. A version without one ran before the kit stored digests. */
const MIGRATION_DIGESTS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS clockify_migration_digests (
  namespace TEXT NOT NULL,
  version INTEGER NOT NULL,
  digest TEXT NOT NULL,
  PRIMARY KEY (namespace, version)
)`;

export const CLOCKIFY_INSTALLATIONS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS clockify_installations (
  workspace_id TEXT NOT NULL,
  addon_id TEXT NOT NULL,
  addon_user_id TEXT NOT NULL,
  as_user TEXT NOT NULL,
  api_url TEXT NOT NULL,
  backend_url TEXT,
  auth_token TEXT NOT NULL,
  webhooks_json TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE')),
  installed_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (workspace_id, addon_id)
)`;

const identifier = /^[a-z][a-z0-9_]*$/;

function checkFragment(fragment: string, columns = false): void {
  const text = fragment.replace(/'(?:''|[^'])*'/g, "0");
  if (!text.trim() || /;|--|\/\*|\0|'/.test(text)) throw new Error("Invalid SQL fragment.");
  let depth = 0;
  let expectColumn = columns;
  for (const [token] of text.matchAll(/[(),]|[^\s(),]+/g)) {
    if (expectColumn && !identifier.test(token)) throw new Error("Invalid SQL column identifier.");
    if (token === "(") depth++;
    if (token === ")") depth--;
    if (depth < 0) throw new Error("Invalid SQL fragment.");
    expectColumn = columns && depth === 0 && token === ",";
  }
  if (depth !== 0 || expectColumn) throw new Error("Invalid SQL fragment.");
}

// A migration that has shipped never changes, and the text of this helper is part of the authors' migrations: a changed
// text stops every add-on that ran it. Add a new version, or a new helper. tests/kit-migrations.test.ts holds the digests.
/** Use trusted migration SQL for the column and constraint definitions. The key accepts a list of column names or a full PRIMARY KEY clause. */
export function defineInstallationTable(options: {
  name: string;
  columnsSql: string;
  primaryKeySql: string;
  extraConstraintsSql?: string;
}): string {
  const { name, columnsSql, primaryKeySql, extraConstraintsSql } = options;
  const key = /^PRIMARY\s+KEY\s*\((.*)\)$/is.exec(primaryKeySql.trim())?.[1] ?? primaryKeySql;
  const names = key.split(",").map((column) => column.trim());
  if (![name, ...names].every((value) => identifier.test(value))) {
    throw new Error("Invalid SQL identifier.");
  }
  checkFragment(columnsSql, true);
  if (extraConstraintsSql !== undefined) checkFragment(extraConstraintsSql);
  return `CREATE TABLE IF NOT EXISTS ${name} (
    workspace_id TEXT NOT NULL,
    addon_id TEXT NOT NULL,
    ${columnsSql},
    PRIMARY KEY (${names.join(", ")}),
    ${extraConstraintsSql ? extraConstraintsSql + "," : ""}
    FOREIGN KEY (workspace_id, addon_id) REFERENCES clockify_installations(workspace_id, addon_id) ON DELETE CASCADE
  )`;
}

export function sql(text: string, params: readonly SqlValue[] = []): SqlStatement {
  for (const param of params) {
    if (typeof param === "number" && !Number.isFinite(param)) {
      throw new RangeError("SQL numeric parameters must be finite.");
    }
  }
  return { sql: singleStatement(text), params };
}

export function sqlText(value: unknown, field: string): string {
  if (typeof value !== "string") throw new TypeError(`Expected SQL string for ${field}.`);
  return value;
}

export function sqlOptionalText(value: unknown, field: string): string | undefined {
  if (value === null || value === undefined) return undefined;
  return sqlText(value, field);
}

export function sqlInt(value: unknown, field: string): number {
  if (typeof value === "bigint") value = Number(value);
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  if (typeof value === "string" && /^-?(?:0|[1-9]\d*)$/.test(value)) {
    const parsed = Number(value);
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  throw new TypeError(`Expected safe integer SQL value for ${field}.`);
}

export async function firstRow(
  db: SqlDatabase,
  statement: SqlStatement,
): Promise<SqlRow | undefined> {
  return (await db.run(statement)).at(0);
}

export function translatePostgresPlaceholders(query: string): string {
  return singleStatement(query, "postgres");
}

function validateMigrations(
  dialect: SqlDialect,
  namespace: string,
  migrations: readonly SqlMigration[],
) {
  if (typeof namespace !== "string" || !namespace.trim()) {
    throw new Error("Migration namespace must not be empty.");
  }
  const sorted = [...migrations].sort((a, b) => a.version - b.version);
  for (let i = 0; i < sorted.length; i += 1) {
    const entry = sorted[i]!;
    if (
      !Number.isInteger(entry.version) ||
      entry.version < 1 ||
      entry.version > MAX_MIGRATION_VERSION
    ) {
      throw new Error(
        `Migration version must be an integer from 1 to ${MAX_MIGRATION_VERSION}: ${String(entry.version)}.`,
      );
    }
    if (i > 0 && sorted[i - 1]!.version === entry.version) {
      throw new Error(`Duplicate migration version ${entry.version} for ${namespace}.`);
    }
    if (!entry.statements.length) {
      throw new Error(`Migration ${entry.version} for ${namespace} must define statements.`);
    }
  }
  return sorted.map(({ version, statements }) => ({
    version,
    statements: statements.map((item) => {
      const statement =
        typeof item === "string" ? sql(item) : "sql" in item ? item : sql(item[dialect]);
      singleStatement(statement.sql, dialect);
      return statement;
    }),
  }));
}

/** The digest that the database keeps. A new layout of a statement is no change. */
async function digestOf(statements: readonly SqlStatement[], dialect: SqlDialect): Promise<string> {
  const text = JSON.stringify(
    statements.map(({ sql, params }) => [withoutLayout(sql, dialect), params]),
  );
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Run each migration of a namespace that did not run yet, in the order of the versions. Returns the versions that ran.
 * The database keeps a digest of the statements of each version. A version that ran with other statements is refused,
 * before any statement runs. A version that ran before the kit stored digests gets the digest of its statements now.
 */
export async function migrate(
  db: SqlDatabase,
  options: MigrateOptions,
): Promise<readonly number[]> {
  const { namespace } = options;
  const migrations = await Promise.all(
    validateMigrations(db.dialect, namespace, options.migrations).map(async (migration) => ({
      ...migration,
      digest: await digestOf(migration.statements, db.dialect),
    })),
  );
  const now = options.now ?? Date.now;
  if (!migrations.length) return [];

  const keepDigest = (version: number, digest: string) =>
    sql(
      "INSERT INTO clockify_migration_digests (namespace, version, digest) VALUES (?, ?, ?) ON CONFLICT (namespace, version) DO NOTHING",
      [namespace, version, digest],
    );

  const applyWithDb = async (target: SqlDatabase): Promise<number[]> => {
    await target.run(sql(CLOCKIFY_MIGRATIONS_TABLE_SQL));
    await target.run(sql(MIGRATION_DIGESTS_TABLE_SQL));
    const rows = await target.run(
      sql(
        "SELECT m.version, d.digest FROM clockify_migrations m LEFT JOIN clockify_migration_digests d ON d.namespace = m.namespace AND d.version = m.version WHERE m.namespace = ? ORDER BY m.version ASC",
        [namespace],
      ),
    );
    const applied = new Map(
      rows.map((row) => [sqlInt(row.version, "version"), sqlOptionalText(row.digest, "digest")]),
    );
    const undigested: SqlStatement[] = [];
    for (const { version, digest } of migrations) {
      if (!applied.has(version)) continue;
      const stored = applied.get(version);
      if (stored === undefined) undigested.push(keepDigest(version, digest));
      else if (stored !== digest && !options.statementsMayChange)
        throw new Error(
          `Migration ${version} of ${namespace} ran in this database with other statements, so the new ones would never run. Put back the statements of version ${version} that ran, and give the change a new version above ${Math.max(...applied.keys(), migrations.at(-1)!.version)}. If the kit or one of its helpers wrote them, this is a defect of the kit release: report it, and stay on the version of the kit before it. A database that holds only test data can be deleted instead.`,
        );
    }
    if (undigested.length) await target.atomic(undigested);
    const newlyApplied: number[] = [];

    for (const { version, statements, digest } of migrations) {
      if (applied.has(version)) continue;
      await target.atomic([
        ...statements,
        sql(
          "INSERT INTO clockify_migrations (namespace, version, applied_at) VALUES (?, ?, ?) ON CONFLICT (namespace, version) DO NOTHING",
          [namespace, version, now()],
        ),
        keepDigest(version, digest),
      ]);
      newlyApplied.push(version);
    }
    return newlyApplied;
  };

  let newlyApplied: number[] = [];
  if (db.withMigrationLock) {
    await db.withMigrationLock(namespace, async (lockedDb) => {
      newlyApplied = await applyWithDb(lockedDb);
    });
  } else {
    newlyApplied = await applyWithDb(db);
  }
  return newlyApplied;
}
