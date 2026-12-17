import { singleStatement } from "./statement";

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
}

export interface SqlDatabase {
  readonly dialect: SqlDialect;
  run(statement: SqlStatement): Promise<readonly SqlRow[]>;
  atomic(statements: readonly SqlStatement[]): Promise<readonly (readonly SqlRow[])[]>;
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

export async function migrate(
  db: SqlDatabase,
  options: MigrateOptions,
): Promise<readonly number[]> {
  const migrations = validateMigrations(db.dialect, options.namespace, options.migrations);
  const now = options.now ?? Date.now;
  if (!migrations.length) return [];

  const applyWithDb = async (target: SqlDatabase): Promise<number[]> => {
    await target.run(sql(CLOCKIFY_MIGRATIONS_TABLE_SQL));
    const existingRows = await target.run(
      sql("SELECT version FROM clockify_migrations WHERE namespace = ? ORDER BY version ASC", [
        options.namespace,
      ]),
    );
    const applied = new Set(existingRows.map((row) => sqlInt(row.version, "version")));
    const newlyApplied: number[] = [];

    for (const migration of migrations) {
      if (applied.has(migration.version)) continue;
      const statements = [
        ...migration.statements,
        sql(
          "INSERT INTO clockify_migrations (namespace, version, applied_at) VALUES (?, ?, ?) ON CONFLICT (namespace, version) DO NOTHING",
          [options.namespace, migration.version, now()],
        ),
      ];
      await target.atomic(statements);
      newlyApplied.push(migration.version);
    }
    return newlyApplied;
  };

  let newlyApplied: number[] = [];
  if (db.withMigrationLock) {
    await db.withMigrationLock(options.namespace, async (lockedDb) => {
      newlyApplied = await applyWithDb(lockedDb);
    });
  } else {
    newlyApplied = await applyWithDb(db);
  }
  return newlyApplied;
}
