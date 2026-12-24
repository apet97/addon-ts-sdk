import { spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { checkAddonReadiness, type ReadinessCheck } from "create-clockify-addon";
import { expect, it, onTestFinished, vi } from "vitest";
import { excerpt } from "../../create-clockify-addon/src/ready.mjs";
import {
  auditHandler,
  auditPage,
  generated,
  ownDatabase,
  project,
  ready,
  readinessTimeoutMs,
  writeHandlers,
} from "./readiness-projects";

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
      decisions: "pass",
      "decisions.tested": "pass",
      manifest: "pass",
      hsts: "pass",
      "auth.unsigned": "pass",
      "lifecycle.installed": "pass",
      "tokens.stored": "pass",
      "auth.foreign": "pass",
      "components.render": "pass",
      "components.headers": "pass",
      "components.access": "pass",
      "components.managers": "pass",
      "routes.success": "pass",
      // Only admins can call its one action.
      "actions.access": "skip",
      "pages.buttons": "pass",
      "tests.routes": "warn",
      webhooks: "pass",
      "jobs.schedules": "pass",
      "jobs.work": "pass",
      "work.seen": "pass",
      // The add-on uses no list with pages.
      "lists.complete": "skip",
      // The add-on updates no record.
      "updates.kept": "skip",
      "input.wrong": "pass",
      // The page lets Clockify's error through, and the kit answers with a page that says what happened.
      "pages.outage": "pass",
      // Its settings page is its own, so Clockify sends no event for it.
      "settings.limited": "skip",
      // None of its requests writes to Clockify.
      "requests.limited": "skip",
      "webhooks.limited": "skip",
      "workspaces.apart": "pass",
      // The page shows only the workspace's own name.
      "names.escaped": "skip",
      "pages.people": "pass",
      "lifecycle.deleted": "pass",
      // The scheduled job stores rows of the workspace, and removal deletes them.
      "lifecycle.cleanup": "pass",
      performance: "pass",
      "logs.redacted": "pass",
      errors: "pass",
      // The generated project has no rules of its own yet.
      invariants: "warn",
      "jobs.messages": "skip",
      "twin.refusals": "pass",
    });
    expect(node.found("twin.refusals")?.message).toBe(
      "The Clockify emulator refused no request of the add-on.",
    );
    expect(node.report.ready).toBe(true);
  },
  readinessTimeoutMs,
);

it(
  "says that npm run verify is still to do when no check fails, because it did not look at the types",
  async () => {
    const { directory, at } = await generated(project);
    await mkdir(at("src/lib"), { recursive: true });
    await writeFile(at("src/lib/hours.ts"), 'export const hours = () => "eight";\n');
    await writeFile(
      at("tests/hours.test.ts"),
      `import assert from "node:assert/strict";
import { test } from "node:test";
import { hours } from "../src/lib/hours.js";
const wrong: number = hours();
test("the hours are there", () => assert.equal(String(wrong), "eight"));
`,
    );
    const bug = { bug: "other hours", file: "src/lib/hours.ts", from: "eight", to: "nine" };
    await writeFile(at("tests/planted.json"), JSON.stringify([bug]));
    const run = (...args: string[]) =>
      spawnSync(process.execPath, args, { cwd: directory, encoding: "utf8" });
    const types = run(at("node_modules/typescript/bin/tsc"), "--noEmit");
    expect(types.stdout).toContain("tests/hours.test.ts");
    const creator = resolve("../create-clockify-addon/bin/create-clockify-addon.mjs");
    const { status, stdout, stderr } = run(creator, "--ready");
    expect(stdout + stderr).toMatch(/^No check failed\. This did not run npm run verify, /m);
    expect(status, stdout + stderr).toBe(0);
  },
  readinessTimeoutMs,
);

it(
  "fails an add-on that uses a request without a measured answer, although it hides the refusal, and one that breaks its own rule",
  async () => {
    const queue = "refused.jsonl";
    vi.stubEnv("CLOCKIFY_TWIN_PROBE_QUEUE", queue);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const { directory, at } = await generated({
      ...project,
      components: { audit: { type: "sidebar", uses: ["workspaces.get", "projects.list"] } },
    });
    // No recording lists projects with a limit of expenses. The page answers only if the name of the queue reached
    // this process.
    await writeFile(
      at(auditPage),
      auditHandler(
        `await ctx.clockify.projects.list({ "expense-limit": 20 }).catch(() => undefined);
  if (process.env.CLOCKIFY_TWIN_PROBE_QUEUE !== "${queue}") throw new Error("The queue is lost.");`,
      ),
    );
    await writeFile(
      at("tests/invariants.test.ts"),
      `import assert from "node:assert/strict";
import { test } from "node:test";
import { checkInvariants, formatInvariantReport } from "@apet97/clockify-addon-sdk/testing";
import { addon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";

test("the rules hold", async () => {
  const report = await checkInvariants({
    addon,
    env: { codec: tokenCodec(Buffer.alloc(32, 1).toString("base64")) },
    invariants: [
      {
        name: "no workspace is ever audited",
        check(world) {
          world.compared(1, "a workspace");
          return false;
        },
      },
    ],
    steps: [{ name: "nothing happens", run: () => undefined }],
    runs: 1,
  });
  assert.ok(report.ok, formatInvariantReport(report));
});
`,
    );
    const report = await checkAddonReadiness({ directory, audit: false, planted: false });
    const found = (id: string) => report.checks.find((check) => check.id === id);
    expect(found("components.render")).toMatchObject({ status: "pass" });
    expect(found("twin.refusals")).toMatchObject({
      status: "fail",
      message: expect.stringMatching(
        /E_TWIN_REFUSAL projects\.list \(GET .*\/projects\): the offline result cannot be trusted/,
      ),
    });
    expect(found("invariants")).toMatchObject({
      status: "fail",
      message: expect.stringContaining('"no workspace is ever audited" failed'),
    });
    expect(report.ready).toBe(false);

    // The generated test, which npm run verify runs, passes with the same warning.
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ["--import", "tsx", "--test", "tests/addon.e2e.test.ts"],
      { cwd: directory, encoding: "utf8" },
    );
    expect(status, stdout + stderr).toBe(0);
    expect(stdout + stderr).toMatch(/warning E_TWIN_REFUSAL projects\.list /);
  },
  readinessTimeoutMs,
);

it(
  "runs the project's rules itself: a test without a rule fails, and a refusal that only the rules reach counts",
  async () => {
    const { directory, at } = await generated({
      ...project,
      components: { audit: { type: "sidebar", uses: ["workspaces.get"] } },
      actions: { peek: { accessLevel: "ADMINS", uses: ["projects.list"] } },
    });
    await writeFile(at(auditPage), auditHandler());
    // The runtime checks call this action too, but only the step below asks for the read that the twin refuses.
    await writeFile(
      at("src/handlers/actions.peek.ts"),
      `import type { ActionHandler } from "../generated/handlers.js";
const handler: ActionHandler<"actions.peek"> = async (ctx) => {
  if ((ctx.body as { deep?: boolean } | null)?.deep)
    await ctx.clockify.projects.list({ "expense-limit": 20 }).catch(() => undefined);
  return { message: "Done." };
};
export default handler;
`,
    );
    const suite = (options: string, holds: boolean) => `import assert from "node:assert/strict";
import { test } from "node:test";
import { checkInvariants, formatInvariantReport } from "@apet97/clockify-addon-sdk/testing";
import { addon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";

test("the rules hold", ${options}async () => {
  const report = await checkInvariants({
    addon,
    env: { codec: tokenCodec(Buffer.alloc(32, 1).toString("base64")) },
    invariants: [
      {
        name: "a planted rule",
        check(world) {
          world.compared(1, "an answer");
          return ${String(holds)};
        },
      },
    ],
    steps: [{ name: "an admin peeks", run: (world) => world.action("/actions/peek", { deep: true }) }],
    runs: 1,
    length: 1,
  });
  assert.ok(report.ok, formatInvariantReport(report));
});
`;
    const outcome = async (test: string) => {
      await writeFile(at("tests/invariants.test.ts"), test);
      const { checks } = await checkAddonReadiness({ directory, audit: false, planted: false });
      return (id: string) => checks.find((check) => check.id === id);
    };
    for (const empty of [suite("{ skip: true }, ", true), "export {};\n"])
      expect((await outcome(empty))("invariants")).toMatchObject({
        status: "fail",
        message: expect.stringContaining("ran no rule"),
      });

    // Under node --test this variable would make the project's own node --test skip its files.
    vi.stubEnv("NODE_TEST_CONTEXT", "child-v8");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    expect((await outcome(suite("", false)))("invariants")).toMatchObject({
      status: "fail",
      message: expect.stringContaining('"a planted rule" failed'),
    });
    const nothing = suite("", true).replace("compared(1", "compared(0");
    expect((await outcome(nothing))("invariants")).toMatchObject({
      status: "fail",
      message: expect.stringContaining('"a planted rule" proved nothing'),
    });

    const held = await outcome(suite("", true));
    // The rule holds, but the twin refused each read that it compares.
    expect(held("invariants")).toMatchObject({
      status: "fail",
      message: expect.stringContaining("The twin refused every projects.list of the add-on"),
    });
    expect(held("twin.refusals")).toMatchObject({
      status: "fail",
      message: expect.stringContaining("E_TWIN_REFUSAL projects.list "),
    });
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

it.runIf(postgres).each([
  ["", undefined],
  // Such a check hears no signal, as on a machine that is still loading the code of the add-on. It is killed.
  [", also of an add-on that is too busy to do it", 8_000],
])(
  "stops the runtime checks when the signal aborts and drops the schema they made%s",
  async (_, busyMs) => {
    const schemas = await ownDatabase(postgres!);
    const { directory, at } = await generated({ ...project, store: "postgres" });
    if (busyMs) {
      const file = at("src/handlers/jobs.backfill.ts");
      const busy = `const until = Date.now() + ${busyMs};\nwhile (Date.now() < until);\n`;
      await writeFile(file, (await readFile(file, "utf8")) + busy);
    }
    const controller = new AbortController();
    const outcome = checkAddonReadiness({
      directory,
      audit: false,
      planted: false,
      signal: controller.signal,
    }).then(
      () => undefined,
      (error: Error) => error,
    );
    await vi.waitFor(async () => expect(await schemas()).not.toEqual([]), {
      timeout: readinessTimeoutMs,
      interval: pollMs,
    });
    controller.abort();
    expect(await outcome).toMatchObject({ name: "AbortError" });
    expect(await schemas()).toEqual([]);
  },
  readinessTimeoutMs,
);

it(
  "tells each check when it has ended, so an open question shows before the add-on runs",
  async () => {
    const { decisions } = project;
    const { directory, at } = await generated({
      ...project,
      decisions: {
        "period.runningTimers": { ...decisions["period.runningTimers"], by: "open" },
      },
    });
    await writeHandlers(at);
    const quick = { directory, audit: false, planted: false, invariants: false };
    const seen: ReadinessCheck[] = [];
    const early = new AbortController();
    const stopped = checkAddonReadiness({
      ...quick,
      signal: early.signal,
      onCheck(check) {
        seen.push(check);
        if (check.status === "fail") early.abort();
      },
    });
    await expect(stopped).rejects.toThrow();
    expect(seen.at(-1)).toMatchObject({ id: "decisions", status: "fail" });

    // The whole run tells each check once, with its last verdict.
    const told: ReadinessCheck[] = [];
    const report = await checkAddonReadiness({
      ...quick,
      onCheck: (check) => void told.push(check),
    });
    const byId = (checks: readonly ReadinessCheck[]) =>
      checks.toSorted((a, b) => a.id.localeCompare(b.id));
    expect(byId(told)).toEqual(byId(report.checks));
  },
  readinessTimeoutMs,
);
