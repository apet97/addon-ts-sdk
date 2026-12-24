// node schema-drop.mjs <project> <file>: drop the schemas in the file that the killed tests of a planted-bug run left.
// It is a process of its own, because a signal ends the run before a promise can.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const [directory, file] = process.argv.slice(2);
const { Client } = createRequire(join(directory, "package.json"))("pg");
const names = readFileSync(file, "utf8")
  .split("\n")
  .slice(0, -1)
  .map((line) => JSON.parse(line));
const client = new Client({
  connectionString: process.env.CLOCKIFY_TEST_POSTGRES_URL,
  connectionTimeoutMillis: 5_000,
  // The server may still work on the last statement of a test that is gone.
  lock_timeout: 5_000,
});
await client.connect();
try {
  const { rows } = await client.query(
    "SELECT nspname AS name FROM pg_namespace WHERE nspname = ANY($1)",
    [names],
  );
  for (const { name } of rows)
    await client.query(
      `DROP SCHEMA IF EXISTS ${client.escapeIdentifier(name)} CASCADE`,
    );
} finally {
  await client.end();
}
