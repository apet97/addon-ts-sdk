import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { onTestFinished } from "vitest";
import { checkAddonReadiness, generateFromSpec } from "../../create-clockify-addon/src/index.mjs";

export const readinessTimeoutMs = 120_000;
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

/** The handlers of `project` that would otherwise still be the generated stubs. */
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
};

/** Write the handlers of `project`, for a copy of its spec too. */
export async function writeHandlers(at: (name: string) => string) {
  for (const [name, text] of Object.entries(written)) await writeFile(at(name), text);
}

export async function generated(spec: object) {
  const directory = await mkdtemp(join(tmpdir(), "ready-built-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const at = (name: string) => join(directory, name);
  await generateFromSpec({ directory, spec });
  await symlink(modules, at("node_modules"), "dir");
  if (spec === project) await writeHandlers(at);
  return { directory, at };
}

export async function ready(
  spec: object,
  change?: (at: (name: string) => string) => Promise<void>,
) {
  const { directory, at } = await generated(spec);
  await change?.(at);
  const report = await checkAddonReadiness({ directory, audit: false });
  return {
    report,
    found: (id: string) => report.checks.find((check) => check.id === id),
    status: Object.fromEntries(report.checks.map((c) => [c.id, c.status])),
  };
}
