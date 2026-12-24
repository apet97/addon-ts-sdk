import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import pg from "pg";
import { onTestFinished, vi } from "vitest";
import { checkAddonReadiness, generateFromSpec } from "../../create-clockify-addon/src/index.mjs";

export const readinessTimeoutMs = 300_000;
const modules = resolve(import.meta.dirname, "../../node_modules");

export const project = {
  specVersion: 2,
  key: "entry-audit",
  name: "Entry audit",
  runtime: "node",
  store: "sqlite",
  components: { audit: { type: "sidebar", uses: ["workspaces.get"] } },
  webhooks: {
    count: {
      events: ["NEW_TIME_ENTRY", "TIMER_STOPPED", "TIME_ENTRY_UPDATED", "TIME_ENTRY_DELETED"],
    },
  },
  lifecycle: { installed: {}, deleted: {}, settingsUpdated: {}, statusChanged: {} },
  jobs: { backfill: { concurrency: "one-per-workspace", every: "hour" } },
  settings: { kind: "hosted", actions: { start: { start: "backfill" } } },
  // The one question that this spec raises. `written` holds the test of the answer.
  decisions: {
    "period.runningTimers": {
      choice: "counted",
      by: "defaulted",
      reason: "The add-on counts entries and no hours, so a timer counts from its start.",
    },
  },
} as const;

export const auditPage = "src/handlers/components.audit.ts";

/** The audit page of `project`, which calls the operation its spec declares. `before` runs first in the handler. */
export function auditHandler(before = "") {
  return `import { html } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";

const handler: ComponentHandler<"components.audit"> = async (ctx) => {
  ${before}
  const workspace = await ctx.clockify.workspaces.get();
  return defineComponent({
    ...page("components.audit"),
    body: html\`<p>\${workspace.name ?? ""}</p>\`,
  })(ctx);
};
export default handler;
`;
}

/** A handler file of a generated project, with `body` as the code of its function. */
export function handlerFile(type: string, id: string, body: string, imports = "") {
  return `${imports}import type { ${type}Handler } from "../generated/handlers.js";

const handler: ${type}Handler<"${id}"> = async (ctx) => {
  ${body}
};
export default handler;
`;
}

/** The handlers of `project` that would otherwise still be the generated stubs, and the test of its recorded answer. */
const written = {
  [auditPage]: auditHandler(),
  "src/handlers/webhooks.count.ts": handlerFile(
    "Webhook",
    "webhooks.count",
    'await ctx.storage.put("counted", ctx.payload.id, true);',
  ),
  "src/handlers/jobs.backfill.ts": handlerFile(
    "Job",
    "jobs.backfill",
    "return { ran: ctx.now() };",
  ),
  "tests/count.test.ts": `import assert from "node:assert/strict";
import { test } from "node:test";
import count from "../src/handlers/webhooks.count.js";

test("counts a timer that still runs", async () => {
  const counted: unknown[] = [];
  await count({
    payload: { id: "running", timeInterval: { end: null } },
    storage: { put: async (_kind: string, id: string) => counted.push(id) },
  } as never);
  assert.deepEqual(counted, ["running"]);
});
`,
};

/** Write these files of `project`, for a copy of its spec too. */
export async function writeHandlers(at: (name: string) => string) {
  for (const [name, text] of Object.entries(written)) await writeFile(at(name), text);
}

/** An empty folder that finds the packages, for one test. */
export async function emptyProject() {
  const directory = await mkdtemp(join(tmpdir(), "ready-built-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const at = (name: string) => join(directory, name);
  await symlink(modules, at("node_modules"), "dir");
  return { directory, at };
}

export async function generated(spec: object) {
  const { directory, at } = await emptyProject();
  await generateFromSpec({ directory, spec });
  if (spec === project) await writeHandlers(at);
  return { directory, at };
}

export async function ready(
  spec: object,
  change?: (at: (name: string) => string) => Promise<void>,
) {
  const { directory, at } = await generated(spec);
  await change?.(at);
  const report = await checkAddonReadiness({ directory, audit: false, planted: false });
  return {
    report,
    found: (id: string) => report.checks.find((check) => check.id === id),
    status: Object.fromEntries(report.checks.map((c) => [c.id, c.status])),
  };
}

/** Lets `jobs.people` make the same steps through a week in this test, however busy the machine is. */
export function steadyWalk() {
  vi.stubEnv("NODE_OPTIONS", `--import=${new URL("./walk-clock.mjs", import.meta.url).href}`);
  onTestFinished(() => void vi.unstubAllEnvs());
}

/**
 * Gives the processes that this test starts a PostgreSQL database of their own, and lists the schemas that they made in
 * it. In the shared database, a test file that runs at the same time makes and drops such schemas too.
 */
export async function ownDatabase(connectionString: string) {
  const name = "ready_" + crypto.randomUUID().replaceAll("-", "");
  const url = new URL(connectionString);
  url.pathname = name;
  // Clients and not pools: the end of a pool does not wait until its connections are closed, and the drop ends an open
  // connection with an error that no test catches.
  const server = new pg.Client({ connectionString });
  await server.connect();
  await server.query(`CREATE DATABASE ${name}`);
  const own = new pg.Client({ connectionString: url.href });
  await own.connect();
  vi.stubEnv("CLOCKIFY_TEST_POSTGRES_URL", url.href);
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await own.end();
    await server.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await server.end();
  });
  return async () =>
    (
      await own.query<{ name: string }>(
        "SELECT schema_name AS name FROM information_schema.schemata WHERE schema_name LIKE 'ready\\_%'",
      )
    ).rows.map(({ name }) => name);
}
