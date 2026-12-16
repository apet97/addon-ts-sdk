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
  readonly statements: readonly (string | SqlStatement)[];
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

export function sql(text: string, params: readonly SqlValue[] = []): SqlStatement {
  for (const param of params) {
    if (typeof param === "number" && !Number.isFinite(param)) {
      throw new RangeError("SQL numeric parameters must be finite.");
    }
  }
  return { sql: text, params };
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
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  if (typeof value === "string" && /^-?(?:0|[1-9]\d*)$/.test(value)) {
    const parsed = Number(value);
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  throw new TypeError(`Expected safe integer SQL value for ${field}.`);
}

export function sqlOptionalInt(value: unknown, field: string): number | undefined {
  if (value === null || value === undefined) return undefined;
  return sqlInt(value, field);
}

export function translatePostgresPlaceholders(query: string): string {
  let out = "";
  let index = 0;
  let paramIndex = 0;
  while (index < query.length) {
    const ch = query[index]!;
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += ch;
      index += 1;
      while (index < query.length) {
        const current = query[index]!;
        out += current;
        index += 1;
        if (current === quote) {
          if (query[index] === quote) {
            out += query[index]!;
            index += 1;
            continue;
          }
          break;
        }
      }
      continue;
    }
    if (ch === "-" && query[index + 1] === "-") {
      const end = query.indexOf("\n", index + 2);
      if (end === -1) {
        out += query.slice(index);
        break;
      }
      out += query.slice(index, end + 1);
      index = end + 1;
      continue;
    }
    if (ch === "/" && query[index + 1] === "*") {
      const end = query.indexOf("*/", index + 2);
      if (end === -1) {
        out += query.slice(index);
        break;
      }
      out += query.slice(index, end + 2);
      index = end + 2;
      continue;
    }
    if (ch === "?") {
      paramIndex += 1;
      out += `$${paramIndex}`;
      index += 1;
      continue;
    }
    out += ch;
    index += 1;
  }
  return out;
}

function validateMigrations(
  namespace: string,
  migrations: readonly SqlMigration[],
): SqlMigration[] {
  if (typeof namespace !== "string" || !namespace.trim()) {
    throw new Error("Migration namespace must not be empty.");
  }
  const sorted = [...migrations].sort((a, b) => a.version - b.version);
  for (let i = 0; i < sorted.length; i += 1) {
    const entry = sorted[i]!;
    if (!Number.isSafeInteger(entry.version) || entry.version < 1) {
      throw new Error(`Migration version must be a positive integer: ${String(entry.version)}.`);
    }
    if (i > 0 && sorted[i - 1]!.version === entry.version) {
      throw new Error(`Duplicate migration version ${entry.version} for ${namespace}.`);
    }
    if (!entry.statements.length) {
      throw new Error(`Migration ${entry.version} for ${namespace} must define statements.`);
    }
  }
  return sorted;
}

function toStatements(items: readonly (string | SqlStatement)[]): SqlStatement[] {
  return items.map((item) => (typeof item === "string" ? sql(item) : item));
}

export async function migrate(
  db: SqlDatabase,
  options: MigrateOptions,
): Promise<readonly number[]> {
  const migrations = validateMigrations(options.namespace, options.migrations);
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
        ...toStatements(migration.statements),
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
