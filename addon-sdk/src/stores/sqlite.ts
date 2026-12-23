import { singleStatement } from "./statement";
import { realpathSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { initializeClockifyStores, type ClockifyStoreOptions, type ClockifyStores } from "./schema";
import type { SqlDatabase, SqlRow, SqlStatement } from "./sql";

export * from "./schema";

export type SqliteDatabaseOptions = string | { readonly filename: string };

const writers = new Map<string | symbol, Promise<void>>();
const busyTimeoutMs = 5000;
const sqliteBusy = 5;
const primaryResultMask = 0xff;

function isBusy(error: unknown): boolean {
  return (
    error instanceof Error &&
    "errcode" in error &&
    typeof error.errcode === "number" &&
    (error.errcode & primaryResultMask) === sqliteBusy
  );
}

function configure(db: DatabaseSync): void {
  db.exec("PRAGMA foreign_keys = ON");
  const until = performance.now() + busyTimeoutMs;
  // Two connections that switch one new file at the same moment refuse each other. The random pause is what lets one of
  // them go first: with equal pauses they meet again and again.
  for (let longest = 1; ; longest = Math.min(longest * 2, 64)) {
    try {
      db.exec("PRAGMA journal_mode = WAL");
      break;
    } catch (error) {
      const remaining = until - performance.now();
      if (!isBusy(error) || remaining <= 0) throw error;
      const pause = Math.min(Math.random() * longest, remaining);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pause);
    }
  }
  db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}`);
}

/** Open one SQLite connection. Close it after all store calls have settled. */
export function createSqliteDatabase(
  filenameOrOptions: SqliteDatabaseOptions,
): SqlDatabase & { close(): void } {
  const filename =
    typeof filenameOrOptions === "string" ? filenameOrOptions : filenameOrOptions.filename;
  const db = new DatabaseSync(filename);
  let key: string | symbol;
  try {
    configure(db);
    key = filename === ":memory:" ? Symbol() : realpathSync(filename);
  } catch (error) {
    db.close();
    throw error;
  }

  function execute(statement: SqlStatement): readonly SqlRow[] {
    const prepared = db.prepare(singleStatement(statement.sql, "sqlite"));
    const methods = prepared as { columns?(): readonly unknown[]; close?(): void };
    try {
      if (methods.columns?.().length === 0) {
        prepared.run(...statement.params);
        return [];
      }
      return prepared.all(...statement.params) as SqlRow[];
    } finally {
      methods.close?.();
    }
  }

  const locked: SqlDatabase = {
    dialect: "sqlite",
    run: async (statement) => execute(statement),
    atomic: async (statements) => statements.map(execute),
  };

  async function afterWriter<T>(operation: () => Promise<T>): Promise<T> {
    const writer = writers.get(key);
    if (writer) await writer;
    return operation();
  }

  function transaction<T>(operation: () => Promise<T>): Promise<T> {
    const task = afterWriter(async () => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = await operation();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        try {
          db.exec("ROLLBACK");
        } catch {
          throw error;
        }
        throw error;
      }
    });
    const clear = () => {
      if (writers.get(key) === tail) writers.delete(key);
    };
    const tail = task.then(clear, clear);
    writers.set(key, tail);
    return task;
  }

  return {
    dialect: "sqlite",
    async run(statement) {
      // When a writer ends, its caller can begin the next one first. This statement would run inside that transaction.
      for (let writer; (writer = writers.get(key));) await writer;
      return execute(statement);
    },
    atomic: (statements) => transaction(() => locked.atomic(statements)),
    withMigrationLock: (_namespace, fn) => transaction(() => fn(locked)),
    close: () => db.close(),
  };
}

export async function createSqliteClockifyStores(
  filenameOrOptions: SqliteDatabaseOptions,
  options?: ClockifyStoreOptions,
): Promise<ClockifyStores & { close(): void }> {
  const db = createSqliteDatabase(filenameOrOptions);
  try {
    return { ...(await initializeClockifyStores(db, options)), close: db.close };
  } catch (error) {
    db.close();
    throw error;
  }
}
