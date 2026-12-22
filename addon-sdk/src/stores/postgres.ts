import { initializeClockifyStores, type ClockifyStoreOptions, type ClockifyStores } from "./schema";
import {
  sql,
  translatePostgresPlaceholders,
  type SqlDatabase,
  type SqlRow,
  type SqlStatement,
} from "./sql";

export * from "./schema";

export interface PgClientLike {
  query(text: string, values?: unknown[]): Promise<{ rows: readonly SqlRow[] }>;
  release(discard?: boolean): void;
}

/** The application owns the pool and closes it after the last request. */
export interface PgPoolLike {
  connect(): Promise<PgClientLike>;
}

export interface PostgresDatabaseOptions {
  readonly schema?: string;
}

function connection(client: PgClientLike): SqlDatabase {
  async function run(statement: SqlStatement) {
    const result = await client.query(translatePostgresPlaceholders(statement.sql), [
      ...statement.params,
    ]);
    return result.rows;
  }
  return {
    dialect: "postgres",
    run,
    async atomic(statements) {
      const results = [];
      for (const statement of statements) results.push(await run(statement));
      return results;
    },
  };
}

function rollbackFailure(cause: unknown, rollback: unknown) {
  return new AggregateError([cause, rollback], "Failed to roll back PostgreSQL transaction.", {
    cause,
  });
}

export function createPostgresDatabase(
  pool: PgPoolLike,
  { schema }: PostgresDatabaseOptions = {},
): SqlDatabase {
  if (schema !== undefined && !/^[a-z][a-z0-9_]*$/.test(schema)) {
    throw new Error("Invalid PostgreSQL schema name.");
  }

  async function transaction<T>(work: (locked: SqlDatabase) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    let discard = true;
    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      discard = false;
      if (schema !== undefined) await client.query(`SET LOCAL search_path TO "${schema}"`);
      const result = await work(connection(client));
      await client.query("COMMIT");
      return result;
    } catch (error) {
      if (discard) throw error;
      try {
        await client.query("ROLLBACK");
      } catch (rollback) {
        discard = true;
        throw rollbackFailure(error, rollback);
      }
      throw error;
    } finally {
      client.release(discard);
    }
  }

  return {
    dialect: "postgres",
    async run(statement) {
      if (schema !== undefined) return transaction((db) => db.run(statement));
      const client = await pool.connect();
      try {
        return await connection(client).run(statement);
      } finally {
        client.release();
      }
    },
    atomic: (statements) => transaction((db) => db.atomic(statements)),
    withMigrationLock: (namespace, fn) =>
      transaction(async (locked) => {
        await locked.run(
          sql("SELECT pg_advisory_xact_lock(hashtext(?))", [`clockify_sdk_migrate:${namespace}`]),
        );
        await locked.run(
          sql(
            `SELECT pg_advisory_xact_lock(hashtext(current_schema() || ':clockify_migrations'))
           WHERE to_regclass('clockify_migration_digests') IS NULL`,
          ),
        );
        await fn(locked);
      }),
  };
}

export function createPostgresClockifyStores(
  pool: PgPoolLike,
  options: ClockifyStoreOptions & PostgresDatabaseOptions = {},
): Promise<ClockifyStores> {
  return initializeClockifyStores(createPostgresDatabase(pool, options), options);
}
