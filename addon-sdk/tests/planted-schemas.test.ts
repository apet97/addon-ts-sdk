import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { expect, it, onTestFinished } from "vitest";

const url = process.env.CLOCKIFY_TEST_POSTGRES_URL;
const repository = resolve(import.meta.dirname, "../..");
const planted = join(repository, "create-clockify-addon/src/planted");

it.skipIf(!url)("drops the schemas that a killed test left, and no other one", async () => {
  const folder = await mkdtemp(join(tmpdir(), "planted-schemas-"));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, "schemas.jsonl");
  const mine = "planted_" + crypto.randomUUID().replaceAll("-", "");
  const pool = new pg.Pool({ connectionString: url });
  onTestFinished(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS ${mine}_kept CASCADE`);
    await pool.end();
  });
  // A schema that somebody else made. The test below cannot make it again.
  await pool.query(`CREATE SCHEMA ${mine}_kept`);
  const script = `
    import pg from "pg";
    const pool = new pg.Pool({ connectionString: process.env.CLOCKIFY_TEST_POSTGRES_URL });
    await pool.query("CREATE SCHEMA ${mine}_pool");
    await pool.query("CREATE TABLE ${mine}_pool.rows (id text)");
    const client = await pool.connect();
    await client.query('CREATE SCHEMA "${mine}_Client"');
    await client.query("CREATE SCHEMA ${mine}_kept").catch(() => undefined);
    console.log("made");
    setInterval(() => undefined, 1_000);
  `;
  const child = spawn(
    process.execPath,
    [
      `--import=${pathToFileURL(join(planted, "schema-watch.mjs")).href}`,
      "--input-type=module",
      "-e",
      script,
    ],
    {
      cwd: repository,
      env: { ...process.env, CLOCKIFY_PLANTED_SCHEMAS: file },
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  await once(child.stdout, "data");
  child.kill("SIGKILL");
  await once(child, "close");
  const left = async () => {
    const { rows } = await pool.query<{ name: string }>(
      "SELECT nspname AS name FROM pg_namespace WHERE starts_with(nspname, $1) ORDER BY 1",
      [mine],
    );
    return rows.map(({ name }) => name.slice(mine.length)).sort();
  };
  expect(await left()).toEqual(["_Client", "_kept", "_pool"]);
  expect((await readFile(file, "utf8")).trim().split("\n")).toHaveLength(2);
  const { status, stderr } = spawnSync(
    process.execPath,
    [join(planted, "schema-drop.mjs"), repository, file],
    { encoding: "utf8" },
  );
  expect(status, stderr).toBe(0);
  expect(await left()).toEqual(["_kept"]);
});
