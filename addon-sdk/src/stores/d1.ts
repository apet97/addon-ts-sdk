import { singleStatement } from "./statement";
import { initializeClockifyStores, type ClockifyStoreOptions, type ClockifyStores } from "./schema";
import {
  CLOCKIFY_MIGRATIONS_TABLE_SQL,
  sql,
  type SqlDatabase,
  type SqlRow,
  type SqlStatement,
  type SqlValue,
} from "./sql";

export * from "./schema";

export interface D1ResultLike {
  readonly results?: readonly SqlRow[];
}

export interface D1PreparedStatementLike {
  bind(...params: SqlValue[]): D1PreparedStatementLike;
  all(): Promise<D1ResultLike>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
  batch(statements: D1PreparedStatementLike[]): Promise<readonly D1ResultLike[]>;
}

const migrationLeaseMs = 30_000;
const maxPollMs = 250;

async function reserveMigration(db: SqlDatabase, namespace: string): Promise<number> {
  await db.run(sql(CLOCKIFY_MIGRATIONS_TABLE_SQL));
  const deadline = Date.now() + migrationLeaseMs;
  for (let delay = 5; Date.now() <= deadline; delay = Math.min(delay * 2, maxPollMs)) {
    const time = Date.now();
    const lock = await db.run(
      sql(
        `INSERT INTO clockify_migrations (namespace, version, applied_at) VALUES (?, 0, ?)
       ON CONFLICT (namespace, version) DO UPDATE SET applied_at = excluded.applied_at
       WHERE clockify_migrations.applied_at <= ?
       RETURNING version`,
        [namespace, time, time - migrationLeaseMs],
      ),
    );
    if (lock.length) return time;
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
  throw new Error("Timed out waiting for the D1 migration lock.");
}

/**
 * Version zero reserves a migration namespace for 30 seconds. Each migration batch
 * renews its own reservation. A missing owner makes the required timestamp null,
 * so D1 aborts the batch before it runs any migration statements.
 */
export function createD1Database(d1: D1DatabaseLike): SqlDatabase {
  let queries = 0;
  let ready: Promise<D1ResultLike> | undefined;
  function ensureForeignKeys() {
    if (!ready) queries++;
    return (ready ??= d1
      .prepare("PRAGMA foreign_keys = ON")
      .all()
      .catch((error: unknown) => {
        ready = undefined;
        throw error;
      }));
  }
  const prepare = ({ sql, params }: SqlStatement) =>
    d1.prepare(singleStatement(sql, "d1")).bind(...params);
  const db: SqlDatabase = {
    dialect: "d1",
    queries: () => queries,
    async run(statement) {
      await ensureForeignKeys();
      queries++;
      return (await prepare(statement).all()).results ?? [];
    },
    async atomic(statements) {
      if (!statements.length) return [];
      await ensureForeignKeys();
      queries++;
      const results = await d1.batch(statements.map(prepare));
      return results.map((result) => result.results ?? []);
    },
    async withMigrationLock(namespace, fn) {
      let acquired = await reserveMigration(db, namespace);
      async function atomic(statements: readonly SqlStatement[]) {
        const renewed = Date.now();
        const renew = sql(
          `INSERT INTO clockify_migrations (namespace, version, applied_at)
           VALUES (?, 0, (SELECT ? FROM clockify_migrations
             WHERE namespace = ? AND version = 0 AND applied_at = ?))
           ON CONFLICT (namespace, version) DO UPDATE SET applied_at = excluded.applied_at`,
          [namespace, renewed, namespace, acquired],
        );
        const [, ...results] = await db.atomic([renew, ...statements]);
        acquired = renewed;
        return results;
      }
      try {
        await fn({
          dialect: "d1",
          run: async (statement) => (await atomic([statement]))[0],
          atomic,
        });
      } finally {
        await db.run(
          sql(
            "DELETE FROM clockify_migrations WHERE namespace = ? AND version = 0 AND applied_at = ?",
            [namespace, acquired],
          ),
        );
      }
    },
  };
  return db;
}

export function createD1ClockifyStores(
  d1: D1DatabaseLike,
  options?: ClockifyStoreOptions,
): Promise<ClockifyStores> {
  return initializeClockifyStores(createD1Database(d1), options);
}
