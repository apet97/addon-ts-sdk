import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createD1Database } from "@apet97/clockify-addon-sdk/stores/d1";
import { createPostgresDatabase } from "@apet97/clockify-addon-sdk/stores/postgres";
import type { SqlDatabase } from "@apet97/clockify-addon-sdk/stores/sql";
import { createSqliteDatabase } from "@apet97/clockify-addon-sdk/stores/sqlite";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { Pool } from "pg";

/** The SQL stores of the SDK. D1 runs in Miniflare. */
export const STORES = ["sqlite", "postgres", "d1"] as const;

export type Store = (typeof STORES)[number];

/** An empty database that disposal removes. */
export interface BenchDatabase extends AsyncDisposable {
  readonly db: SqlDatabase;
}

export async function open(store: Store): Promise<BenchDatabase> {
  switch (store) {
    case "sqlite": {
      const directory = mkdtempSync(join(tmpdir(), "addon-sdk-bench-"));
      const db = createSqliteDatabase(join(directory, "bench.sqlite"));
      return {
        db,
        [Symbol.asyncDispose]: async () => {
          db.close();
          rmSync(directory, { recursive: true, force: true });
        },
      };
    }
    case "postgres": {
      const connectionString = process.env.CLOCKIFY_TEST_POSTGRES_URL;
      assert.ok(
        connectionString,
        "Set CLOCKIFY_TEST_POSTGRES_URL to an isolated PostgreSQL 16 test database.",
      );
      const pool = new Pool({
        connectionString,
        connectionTimeoutMillis: 5_000,
      });
      const schema = "bench_" + crypto.randomUUID().replaceAll("-", "");
      await pool.query("CREATE SCHEMA " + schema);
      return {
        db: createPostgresDatabase(pool, { schema }),
        [Symbol.asyncDispose]: async () => {
          await pool.query("DROP SCHEMA " + schema + " CASCADE");
          const left = await pool.query(
            "SELECT 1 FROM pg_namespace WHERE nspname = $1",
            [schema],
          );
          await pool.end();
          assert.equal(left.rowCount, 0, "The bench schema is removed.");
        },
      };
    }
    case "d1": {
      const miniflare = new Miniflare(
        convertV4MiniflareOptions({
          cf: false,
          modules: true,
          script: 'export default { fetch() { return new Response("ok"); } }',
          d1Databases: { DB: "bench" },
        }),
      );
      return {
        db: createD1Database(await miniflare.getD1Database("DB")),
        [Symbol.asyncDispose]: () => miniflare.dispose(),
      };
    }
  }
}

/** A database view that counts its round trips. */
export function counted(db: SqlDatabase): {
  readonly db: SqlDatabase;
  trips(): number;
} {
  let trips = 0;
  return {
    db: {
      ...db,
      run(statement) {
        trips++;
        return db.run(statement);
      },
      atomic(statements) {
        trips++;
        return db.atomic(statements);
      },
    },
    trips: () => trips,
  };
}
