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
  on?(event: "error", listener: (error: Error) => void): unknown;
  off?(event: "error", listener: (error: Error) => void): unknown;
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

const ignore = () => {};

/**
 * Take a client that survives a lost connection. A client in use emits `error` then, which ends the process when nobody
 * listens, and the pool listens only to idle clients. The statement that runs rejects with the same error.
 */
async function checkOut(pool: PgPoolLike) {
  const client = await pool.connect();
  client.on?.("error", ignore);
  return {
    client,
    release(discard?: boolean) {
      client.off?.("error", ignore);
      client.release(discard);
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
    const { client, release } = await checkOut(pool);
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
      release(discard);
    }
  }

  return {
    dialect: "postgres",
    async run(statement) {
      if (schema !== undefined) return transaction((db) => db.run(statement));
      const { client, release } = await checkOut(pool);
      // As pool.query does: after a failure, the next statement gets another connection. This one can be closing.
      let discard = true;
      try {
        const rows = await connection(client).run(statement);
        discard = false;
        return rows;
      } finally {
        release(discard);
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
