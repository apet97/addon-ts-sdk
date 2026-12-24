// node schema-drop.mjs <project> <names>: drop the schemas in the JSON list that the killed tests of a planted-bug run
// left. It writes the name of each one that is gone as a line of JSON, and on stderr why another one stays.
// It is a process of its own, because a signal ends the run before a promise can.
import { createRequire } from "node:module";
import { join } from "node:path";

const [directory, list] = process.argv.slice(2);
const names = JSON.parse(list);
const gone = (name) => console.log(JSON.stringify(name));
/** An error for several addresses of one host has a code and no message. */
const stays = (error) => console.error(error.message || error.code);

try {
  const { Client } = createRequire(join(directory, "package.json"))("pg");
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
    const there = new Set(rows.map(({ name }) => name));
    names.filter((name) => !there.has(name)).forEach(gone);
    for (const name of there)
      await client
        .query(`DROP SCHEMA IF EXISTS ${client.escapeIdentifier(name)} CASCADE`)
        .then(() => gone(name), stays);
  } finally {
    await client.end();
  }
} catch (error) {
  stays(error);
}
