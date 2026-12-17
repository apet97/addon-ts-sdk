import { mkdtemp, rm, symlink } from "node:fs/promises";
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
  webhooks: { count: { events: ["NEW_TIME_ENTRY", "TIME_ENTRY_UPDATED"] } },
  lifecycle: { installed: {}, deleted: {}, settingsUpdated: {}, statusChanged: {} },
  jobs: { backfill: { concurrency: "one-per-workspace", every: "hour" } },
  settings: { kind: "hosted", actions: { start: { start: "backfill" } } },
} as const;

export async function generated(spec: object) {
  const directory = await mkdtemp(join(tmpdir(), "ready-built-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const at = (name: string) => join(directory, name);
  await generateFromSpec({ directory, spec });
  await symlink(modules, at("node_modules"), "dir");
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
