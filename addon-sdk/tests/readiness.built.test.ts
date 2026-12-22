import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import pg from "pg";
import { expect, it, onTestFinished, vi } from "vitest";
import { checkAddonReadiness } from "../../create-clockify-addon/src/index.mjs";
import { excerpt } from "../../create-clockify-addon/src/ready.mjs";
import { generated, project, ready, readinessTimeoutMs } from "./readiness-projects";

const pollMs = 20;
const postgres = process.env.CLOCKIFY_TEST_POSTGRES_URL;

it(
  "runs a Node add-on on the built SDK in the emulator and passes every runtime check",
  async () => {
    const node = await ready(project);
    expect(node.status).toEqual({
      spec: "pass",
      scopes: "pass",
      "source.hosts": "pass",
      "source.secrets": "pass",
      "source.logging": "pass",
      "source.ids": "pass",
      plan: "pass",
      storage: "pass",
      deployment: "pass",
      key: "pass",
      listing: "warn",
      manifest: "pass",
      hsts: "pass",
      "auth.unsigned": "pass",
      "lifecycle.installed": "pass",
      "tokens.stored": "pass",
      "auth.foreign": "pass",
      "components.render": "pass",
      "components.headers": "pass",
      "components.access": "pass",
      "routes.success": "pass",
      "tests.routes": "warn",
      webhooks: "pass",
      "jobs.schedules": "pass",
      "jobs.work": "pass",
      "lists.complete": "pass",
      "input.wrong": "pass",
      // The page passes Clockify's error on, so the person sees an empty HTTP 500.
      "pages.outage": "warn",
      "operator.variables": "skip",
      "lifecycle.deleted": "pass",
      // The scheduled job stores rows of the workspace, and removal deletes them.
      "lifecycle.cleanup": "pass",
      performance: "pass",
      "logs.redacted": "pass",
      errors: "pass",
    });
    expect(node.report.ready).toBe(true);
  },
  readinessTimeoutMs,
);

it(
  "says how the add-on process stopped and shows its first error lines without Node warnings",
  async () => {
    const stop = async (code: string) => {
      const { report, found } = await ready(project, async (at) => {
        const handler = at("src/handlers/components.audit.ts");
        await writeFile(handler, code + (await readFile(handler, "utf8")));
      });
      expect(report.ready).toBe(false);
      return found("runtime");
    };
    const intro =
      "before the runtime checks finished. Run npm install, then npm run verify. Its stderr:";
    expect(await stop('throw new Error("Startup failed.");\n')).toMatchObject({
      id: "runtime",
      status: "fail",
      message: `The add-on process exited with code 1 ${intro} Error: Startup failed. at <anonymous> (./src/handlers/components.audit.ts:1:7)`,
    });
    expect(
      await stop(
        'console.error("(node:1) ExperimentalWarning: SQLite is an experimental feature");\nconsole.error("Missing ADDON_KEY.");\nprocess.exit(3);\n',
      ),
    ).toMatchObject({
      id: "runtime",
      status: "fail",
      message: `The add-on process exited with code 3 ${intro} Missing ADDON_KEY.`,
    });
  },
  readinessTimeoutMs,
);

it("leaves out Node warnings, with or without a code, and their hint whatever the Node executable is called", async () => {
  const { stderr } = spawnSync(
    process.execPath,
    [
      "-e",
      'process.emitWarning("Synthetic."); process.emitWarning("Coded.", { code: "DEP0040", type: "DeprecationWarning" }); setImmediate(() => console.error("(Use `npm start` to try again.)\\nMissing ADDON_KEY."));',
    ],
    { argv0: "clockify-node", encoding: "utf8" },
  );
  expect(stderr).toContain("(Use `clockify-node --trace-warnings ...`");
  expect(stderr).toMatch(/^\(node:\d+\) \[DEP0040\] DeprecationWarning: Coded\.$/m);
  expect(await excerpt(stderr, process.cwd())).toEqual([
    "(Use `npm start` to try again.)",
    "Missing ADDON_KEY.",
  ]);
});

it.runIf(postgres)(
  "stops the runtime checks when the signal aborts and drops the schema they made",
  async () => {
    const pool = new pg.Pool({ connectionString: postgres });
    onTestFinished(() => pool.end());
    const schemas = async () =>
      (
        await pool.query<{ name: string }>(
          "SELECT schema_name AS name FROM information_schema.schemata WHERE schema_name LIKE 'ready\\_%'",
        )
      ).rows.map(({ name }) => name);
    const before = await schemas();
    const { directory } = await generated({ ...project, store: "postgres" });
    const controller = new AbortController();
    const outcome = checkAddonReadiness({
      directory,
      audit: false,
      signal: controller.signal,
    }).then(
      () => undefined,
      (error: Error) => error,
    );
    let made: string | undefined;
    await vi.waitFor(
      async () => {
        made = (await schemas()).find((name) => !before.includes(name));
        expect(made).toBeDefined();
      },
      { timeout: readinessTimeoutMs, interval: pollMs },
    );
    controller.abort();
    expect(await outcome).toMatchObject({ name: "AbortError" });
    expect(await schemas()).not.toContain(made);
  },
  readinessTimeoutMs,
);
