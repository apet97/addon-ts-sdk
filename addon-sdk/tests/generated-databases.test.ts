import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { generateFromSpec, type AddonSpec } from "create-clockify-addon";
import { invariantsTestSource } from "../../create-clockify-addon/src/e2e.mjs";
import { projectNode } from "../../create-clockify-addon/src/node-version.mjs";
import { noWorker, tooOldFor } from "./node-needs";
import { generated, handlerFile } from "./readiness-projects";

// It uses AsyncDisposableStack, which came with Node 24.
const noPostgres = tooOldFor("The generated test of a PostgreSQL project", projectNode);

const handler = `import { json } from "@apet97/clockify-addon-sdk/define";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import type { ActionHandler } from "../generated/handlers.js";

const handler: ActionHandler<"actions.count"> = async (ctx) => {
  if (!ctx.db) throw new Error("no database");
  const [row] = await ctx.db.run(
    sql(
      "INSERT INTO counts (workspace_id, n) VALUES (?, 1) ON CONFLICT (workspace_id) DO UPDATE SET n = counts.n + 1 RETURNING n",
      [ctx.workspaceId],
    ),
  );
  return json({ n: Number(row?.n) });
};
export default handler;
`;

const invariants = `import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { defineInvariants } from "@apet97/clockify-addon-sdk/testing";

export const invariants = defineInvariants({
  runs: 3,
  invariants: [
    {
      name: "a stored count is above zero",
      async check({ db, compared }) {
        const rows = await db.run(sql("SELECT n FROM counts"));
        compared(rows.length, "a stored count");
        return rows.every(({ n }) => Number(n) > 0);
      },
    },
  ],
  steps: [{ name: "count", run: ({ action }) => action("/actions/count") }],
});
`;

/** The tests of a new project that stores a number: the one that the generator writes and the one of the workflow. */
async function testsOf(
  target: { runtime: "worker"; store: "d1" } | { runtime: "node"; store: "postgres" },
) {
  const directory = await mkdtemp(join(tmpdir(), "generated-databases-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const at = (name: string) => join(directory, name);
  await generateFromSpec({
    directory,
    spec: {
      specVersion: 2,
      key: "count-clicks",
      name: "Count clicks",
      ...target,
      actions: { count: { accessLevel: "EVERYONE", calledBy: "A script of the owner." } },
      migrations: [
        {
          version: 1,
          statements: ["CREATE TABLE counts (workspace_id TEXT PRIMARY KEY, n INTEGER NOT NULL)"],
        },
      ],
    },
  });
  await symlink(resolve(import.meta.dirname, "../../node_modules"), at("node_modules"), "junction");
  await writeFile(at("src/handlers/actions.count.ts"), handler);
  await mkdir(at("workflow"), { recursive: true });
  await writeFile(at("workflow/invariants.ts"), invariants);
  await writeFile(at("tests/invariants.test.ts"), invariantsTestSource(target.store));
  const run = (...args: string[]) => {
    const result = spawnSync(process.execPath, args, { cwd: directory, encoding: "utf8" });
    return { status: result.status, output: result.stdout + result.stderr };
  };
  const types = run(at("node_modules/typescript/bin/tsc"), "--noEmit");
  expect(types.status, types.output).toBe(0);
  const files = ["tests/invariants.test.ts", "tests/routes.test.ts"];
  return run("--import", "tsx", "--test", "--test-reporter=tap", ...files);
}

const settings = {
  lifecycle: { settingsUpdated: {} },
  settings: {
    kind: "managed",
    tabs: [
      {
        id: "general",
        name: "General",
        settings: [{ id: "maxHours", name: "Maximum hours", type: "NUMBER", value: 12 }],
      },
    ],
  },
};
const jobs = { jobs: { tidy: {} } };
/** A database has the tables of the job runs only when the add-on has a job. A job needs a database. */
const parts = [
  { has: "neither settings nor a job", spec: {} },
  { has: "settings and no job", spec: settings },
  { has: "a job and no settings", spec: jobs },
  { has: "settings and a job", spec: { ...settings, ...jobs } },
];

it.for(
  (["memory", "sqlite", "postgres", "d1"] as const).flatMap((store) =>
    parts
      .filter(({ spec }) => store !== "memory" || !("jobs" in spec))
      .map((part) => ({ store, ...part })),
  ),
)(
  "passes its generated test on $store with $has",
  { timeout: 300_000 },
  async ({ store, spec }, { skip }) => {
    if (store === "d1" && noWorker) return skip(noWorker);
    if (store === "postgres" && !process.env.CLOCKIFY_TEST_POSTGRES_URL)
      return skip("needs CLOCKIFY_TEST_POSTGRES_URL");
    if (store === "postgres" && noPostgres) return skip(noPostgres);
    const directory = await mkdtemp(join(tmpdir(), "generated-databases-"));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    await generateFromSpec({
      directory,
      spec: {
        specVersion: 2,
        key: "generated-test",
        name: "Generated test",
        runtime: store === "d1" ? "worker" : "node",
        store,
        ...spec,
      } as AddonSpec,
    });
    const modules = resolve(import.meta.dirname, "../../node_modules");
    await symlink(modules, join(directory, "node_modules"), "junction");
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ["--import", "tsx", "--test", "tests/addon.e2e.test.ts"],
      { cwd: directory, encoding: "utf8" },
    );
    expect(status, stdout + stderr).toBe(0);
  },
);

/** Loaded before a test: it stops the process before the second request to a local server, for longer than a connection rests. */
const heldUp = `const real = fetch;
let calls = 0;
globalThis.fetch = async (url, init) => {
  if (String(url).startsWith("http://127.0.0.1") && ++calls === 2) {
    // The connection of the first request rests before the process stops.
    await new Promise((done) => setTimeout(done, 50));
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 7_000);
    console.log("held up");
  }
  return real(url, init);
};
`;

it("passes its generated test on a machine that holds it up between two requests", async () => {
  const { directory, at } = await generated({
    specVersion: 2,
    key: "held-up",
    name: "Held up",
    runtime: "node",
    store: "memory",
  } as AddonSpec);
  await writeFile(at("held-up.mjs"), heldUp);
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ["--import", "tsx", "--import", "./held-up.mjs", "--test", "tests/addon.e2e.test.ts"],
    { cwd: directory, encoding: "utf8" },
  );
  expect(stdout).toContain("held up");
  expect(status, stdout + stderr).toBe(0);
}, 300_000);

it("waits for the job of one action before the next action of a built Worker starts another", async ({
  skip,
}) => {
  if (noWorker) return skip(noWorker);
  const job = (operation: string) => ({ concurrency: "one-per-workspace", uses: [operation] });
  const { directory, at } = await generated({
    specVersion: 2,
    key: "two-jobs",
    name: "Two jobs",
    runtime: "worker",
    store: "d1",
    jobs: { tags: job("tags.list"), clients: job("clients.list") },
    components: {
      main: {
        type: "sidebar",
        actions: { refreshTags: { start: "tags" }, refreshClients: { start: "clients" } },
      },
    },
  } as AddonSpec);
  for (const list of ["tags", "clients"])
    await writeFile(
      at(`src/handlers/jobs.${list}.ts`),
      handlerFile(
        "Job",
        `jobs.${list}`,
        `for (let read = 0; read < 5; read++) await ctx.clockify.${list}.list({ page: 1 });`,
      ),
    );
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ["--import", "tsx", "--test", "tests/addon.e2e.test.ts"],
    { cwd: directory, encoding: "utf8" },
  );
  expect(status, stdout + stderr).toBe(0);
}, 300_000);

it("runs a D1 project's own tests on a local D1", { timeout: 300_000 }, async ({ skip }) => {
  if (noWorker) return skip(noWorker);
  const { status, output } = await testsOf({ runtime: "worker", store: "d1" });
  expect(status, output).toBe(0);
  expect(output).toMatch(/^# pass 2$/m);
});

it.skipIf(!process.env.CLOCKIFY_TEST_POSTGRES_URL)(
  "runs a PostgreSQL project's own tests on the test database",
  { timeout: 300_000 },
  async () => {
    const { status, output } = await testsOf({ runtime: "node", store: "postgres" });
    expect(status, output).toBe(0);
    expect(output).toMatch(/^# pass 2$/m);
  },
);
