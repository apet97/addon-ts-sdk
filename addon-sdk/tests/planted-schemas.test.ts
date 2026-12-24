import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { expect, it, onTestFinished, vi } from "vitest";
import { dropSchemas } from "../../create-clockify-addon/src/planted/schemas.mjs";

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
  dropSchemas(repository, file);
  expect(await left()).toEqual(["_kept"]);
});

it.skipIf(!url)("names a schema that it cannot drop, and drops the others", async () => {
  const folder = await mkdtemp(join(tmpdir(), "planted-schemas-"));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, "schemas.jsonl");
  const mine = "planted_" + crypto.randomUUID().replaceAll("-", "");
  const [held, free] = [`${mine}_a_held`, `${mine}_b_free`];
  const pool = new pg.Pool({ connectionString: url });
  onTestFinished(async () => {
    for (const name of [held, free]) await pool.query(`DROP SCHEMA IF EXISTS ${name} CASCADE`);
    await pool.end();
  });
  for (const name of [held, free]) {
    await pool.query(`CREATE SCHEMA ${name}`);
    await pool.query(`CREATE TABLE ${name}.rows (id text)`);
  }
  await writeFile(file, [held, free].map((name) => JSON.stringify(name) + "\n").join(""));
  const said: string[] = [];
  const error = vi.spyOn(console, "error").mockImplementation((text) => void said.push(text));
  onTestFinished(() => error.mockRestore());

  const holder = await pool.connect();
  try {
    await holder.query("BEGIN");
    await holder.query(`SELECT * FROM ${held}.rows`);
    dropSchemas(repository, file);
  } finally {
    await holder.query("ROLLBACK");
    holder.release();
  }
  expect(said).toEqual([
    expect.stringMatching(`^warn .*DROP SCHEMA "${held}" CASCADE;.*lock timeout`),
  ]);
  expect(said[0]).not.toContain(free);
  const { rows } = await pool.query("SELECT 1 FROM pg_namespace WHERE nspname = $1", [free]);
  expect(rows).toEqual([]);

  // Without the lock it drops the rest and says nothing.
  dropSchemas(repository, file);
  expect(said).toHaveLength(1);
});

it("names every schema when PostgreSQL does not answer, and never the password", async () => {
  const folder = await mkdtemp(join(tmpdir(), "planted-schemas-"));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, "schemas.jsonl");
  await writeFile(file, '"one"\n"two"\n');
  vi.stubEnv("CLOCKIFY_TEST_POSTGRES_URL", "postgres://tester:hidden-word@127.0.0.1:1/addon_test");
  onTestFinished(() => void vi.unstubAllEnvs());
  const said: string[] = [];
  const error = vi.spyOn(console, "error").mockImplementation((text) => void said.push(text));
  onTestFinished(() => error.mockRestore());
  dropSchemas(repository, file);
  expect(said).toEqual([
    expect.stringMatching(
      /^warn .*DROP SCHEMA "one" CASCADE; DROP SCHEMA "two" CASCADE;.*ECONNREFUSED/,
    ),
  ]);
  expect(said[0]).not.toContain("hidden-word");
});
