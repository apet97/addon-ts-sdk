import pg from "pg";
import { onTestFinished } from "vitest";
import { createPostgresDatabase } from "../src/stores/postgres";
import { createSqliteDatabase, type SqlDatabase } from "../src/stores/sqlite";

/** The PostgreSQL server for the tests. Without it their cases on PostgreSQL do not run. */
export const postgresUrl = process.env.CLOCKIFY_TEST_POSTGRES_URL;

/** An empty database of this test alone. It goes when the test ends. */
export async function ownDatabase(store: "sqlite" | "postgres"): Promise<SqlDatabase> {
  if (store === "sqlite") {
    const db = createSqliteDatabase(":memory:");
    onTestFinished(() => db.close());
    return db;
  }
  const pool = new pg.Pool({ connectionString: postgresUrl });
  const schema = "own_" + crypto.randomUUID().replaceAll("-", "");
  await pool.query("CREATE SCHEMA " + schema);
  onTestFinished(async () => {
    await pool.query(`DROP SCHEMA ${schema} CASCADE`);
    await pool.end();
  });
  return createPostgresDatabase(pool, { schema });
}
