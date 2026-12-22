import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { format } from "prettier";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  checkAddonReadiness,
  checkAddonScopes,
  checkGeneratedAddon,
  generateFromSpec,
  type AddonSpec,
} from "create-clockify-addon";
import { compileSpec } from "../../create-clockify-addon/src/compile.mjs";
import { projectNode } from "../../create-clockify-addon/src/node-version.mjs";
import { PROJECTION_EVENTS } from "../src/define/projections";
import { INVARIANT_PROJECTION } from "../src/testing";
import { run, script, verifyWithoutPlanted } from "./creator-projects";
import { noWorker, tooOldFor } from "./node-needs";

const base = {
  specVersion: 2,
  key: "entry-copy",
  name: "Entry copy",
  description: "Keeps a copy of the workspace's time entries.",
  runtime: "node",
  store: "sqlite",
};
const entries = { source: "timeEntries", running: true };
const declared = { projections: { entries } };

// A test here installs nothing, but it type-checks and runs a generated project in child processes.
const timeoutMs = 600_000;
// It uses AsyncDisposableStack, which came with Node 24.
const noPostgres = tooOldFor("The generated test of a PostgreSQL project", projectNode);

/** How many runs the generated test of the projection makes here. In the examples it makes 20 and more. */
const RUNS = 3;

/** A new add-on from these spec fields, with these files in place of what the generator wrote. */
async function project(fields: object, files: Readonly<Record<string, string>> = {}) {
  const directory = await mkdtemp(join(tmpdir(), "creator-projections-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await generateFromSpec({ directory, spec: { ...base, ...fields } as AddonSpec });
  await symlink(
    resolve(import.meta.dirname, "../../node_modules"),
    join(directory, "node_modules"),
    "junction",
  );
  for (const [name, source] of Object.entries(files))
    await writeFile(join(directory, name), await format(source, { filepath: name }));
  const rules = join(directory, "tests/projections.test.ts");
  const written = await readFile(rules, "utf8").catch(() => undefined);
  if (written) {
    const shorter = written.replace(
      /^( *)(faults: .*,)\n(?: *\/\/ .*\n *runs: 5,\n)?/m,
      `$1$2\n$1runs: ${RUNS},\n`,
    );
    expect(shorter).toContain(`runs: ${RUNS},`);
    await writeFile(rules, shorter);
  }
  return directory;
}

const test = (directory: string, name: string) =>
  run(directory, process.execPath, ["--import", "tsx", "--test", `tests/${name}.test.ts`]);

describe("a spec with a projection", () => {
  it("adds the subscriptions, the hourly job and the scopes that the kit needs for the table", () => {
    const { manifest, schedules } = compileSpec({ ...base, ...declared });
    expect(manifest.webhooks.map(({ event }: { event: string }) => event)).toEqual([
      ...PROJECTION_EVENTS,
    ]);
    expect(manifest.scopes).toEqual(["TIME_ENTRY_READ", "USER_READ"]);
    expect(schedules).toEqual(["projection.entries"]);
  });

  it("leaves the event of a split to a webhook of the add-on, which needs no other event then", () => {
    const { manifest } = compileSpec({
      ...base,
      ...declared,
      webhooks: { splits: { events: "TIME_ENTRY_SPLIT" } },
    });
    expect(manifest.webhooks.map(({ event }: { event: string }) => event)).toEqual([
      "TIME_ENTRY_SPLIT",
      ...PROJECTION_EVENTS,
    ]);
  });

  it("lets an action start the hourly job now", () => {
    const { slots } = compileSpec({
      ...base,
      ...declared,
      actions: { refresh: { start: "projection.entries" } },
    });
    expect(slots.map(({ id, start }: { id: string; start: unknown }) => [id, start])).toEqual([
      ["actions.refresh", { job: "projection.entries", succeeded: "succeeded" }],
    ]);
  });

  it("adds the scopes of the changed and reconciled handlers to those of the kit", () => {
    const { manifest } = compileSpec({
      ...base,
      projections: {
        entries: {
          ...entries,
          changed: { uses: ["projects.get"] },
          reconciled: { uses: ["reports.detailed"] },
        },
      },
    });
    expect(manifest.scopes).toEqual([
      "PROJECT_READ",
      "REPORTS_READ",
      "TIME_ENTRY_READ",
      "USER_READ",
    ]);
  });

  it.each([
    [{ ...declared, store: "memory" }, "Set store to sqlite or postgres"],
    [{ ...declared, runtime: "worker", store: "memory" }, "Set store to d1"],
    [
      { ...declared, webhooks: { mine: { events: ["NEW_TAG", "TIMER_STOPPED"] } } },
      "Projection entries receives TIMER_STOPPED",
    ],
    [
      {
        ...declared,
        migrations: [{ version: 1, statements: ["CREATE TABLE entries (workspace_id TEXT)"] }],
      },
      "projections.entries",
    ],
    [{ projections: { entries, others: entries } }, "At most 1"],
    [{ projections: { clockify_entries: entries } }, "$.projections.clockify_entries"],
    [{ projections: { order: entries } }, "cannot have the name order"],
    [{ projections: { entries: { ...entries, fields: ["tagIds"] } } }, "entries.fields[0]"],
    [{ projections: { entries: { ...entries, since: { days: 0 } } } }, "entries.since.days"],
    [{ projections: { entries: { source: "timeEntries" } } }, "entries.running"],
    [{ ...declared, scopes: ["TIME_ENTRY_READ"] }, "USER_READ (users.list)"],
    [{ ...declared, actions: { refresh: { start: "projection.others" } } }, "Unknown job"],
  ])("refuses %j", (patch, message) => {
    expect(() => compileSpec({ ...base, ...patch })).toThrow(message);
  });
});

describe("a new add-on with one projection", () => {
  it(
    "passes npm run verify without a handler, and its test runs the projection's invariant",
    async () => {
      const directory = await project(declared);
      expect(await readdir(join(directory, "src/handlers")).catch(() => [])).toEqual([]);
      const verified = verifyWithoutPlanted(directory);
      expect(verified.status, verified.output).toBe(0);
      expect(await checkAddonScopes({ directory })).toMatchObject({
        findings: [],
        scopes: { required: ["TIME_ENTRY_READ", "USER_READ"] },
      });
    },
    timeoutMs,
  );

  it(
    "gives its handlers the changed rows, the reconcile result and a typed read, and catches a handler that breaks the table",
    async () => {
      const changed = (
        body: string,
      ) => `import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import type { ProjectionChangedHandler } from "../generated/handlers.js";
const handler: ProjectionChangedHandler<"projections.entries.changed"> = async (ctx, change) => {
  const billable: boolean | undefined = change.after?.billable;
  const project = await ctx.clockify.projects.get({ projectId: change.after?.projectId ?? "" }).catch(() => undefined);
  await ctx.db?.run(${body});
};
export default handler;`;
      const noted = `sql("INSERT INTO notes (workspace_id, text) VALUES (?, ?)", [ctx.workspaceId, String(billable) + (project?.id ?? "")])`;
      const directory = await project(
        {
          projections: {
            entries: {
              ...entries,
              fields: ["projectId", "billable"],
              since: { days: 7 },
              changed: { uses: ["projects.get"] },
              reconciled: {},
            },
          },
          components: { panel: { type: "sidebar", label: "Copy" } },
          migrations: [
            {
              version: 1,
              statements: ["CREATE TABLE notes (workspace_id TEXT NOT NULL, text TEXT NOT NULL)"],
            },
          ],
        },
        {},
      );
      // The stubs type-check. A stub that lists an operation is pending, as each other handler is.
      const fast = script(directory, "verify:fast");
      expect(fast.status, fast.output).toBe(0);
      expect(fast.output).toContain(
        "pending E_OPERATION_UNUSED projections.entries.changed lists projects.get in uses",
      );
      // One that lists none is pending too, because it does nothing.
      expect(fast.output).toContain(
        "pending E_HANDLER_STUB projections.entries.reconciled is still the generated stub",
      );

      const at = (name: string) => join(directory, "src/handlers", name);
      const write = async (name: string, source: string) =>
        writeFile(at(name), await format(source, { parser: "typescript" }));
      await write("projections.entries.changed.ts", changed(noted));
      await write(
        "projections.entries.reconciled.ts",
        `import type { ProjectionReconciledHandler } from "../generated/handlers.js";
import { projections } from "../generated/projections.js";
const handler: ProjectionReconciledHandler<"projections.entries.reconciled"> = async (ctx, result) => {
  const rows = await projections.entries.rows(ctx);
  if (rows.length !== result.entries) throw new Error("The table and the result differ.");
};
export default handler;`,
      );
      await write(
        "components.panel.ts",
        `import { html } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { projections } from "../generated/projections.js";
const handler: ComponentHandler<"components.panel"> = async (ctx) => {
  const rows = await projections.entries.rows(ctx, { where: { billable: true } });
  const ids: (string | null)[] = rows.map((row) => row.projectId);
  return defineComponent({ ...page("components.panel"), body: html\`<p>\${String(ids.length)}</p>\` })(ctx);
};
export default handler;`,
      );
      const verified = verifyWithoutPlanted(directory);
      expect(verified.status, verified.output).toBe(0);
      const ready = await checkAddonReadiness({ directory, audit: false, planted: false });
      expect(ready.checks.find(({ id }) => id === "scopes")).toMatchObject({ status: "pass" });

      await write(
        "projections.entries.changed.ts",
        changed(
          `sql("UPDATE entries SET billable = 1 - billable, observed_at = ? WHERE id = ? AND ? = ?", [ctx.now() + 9e11, ctx.payload.id, String(billable), String(billable) + (project ? "" : "")])`,
        ),
      );
      const broken = test(directory, "projections");
      expect(broken.status).not.toBe(0);
      expect(broken.output).toContain(`Invariant "${INVARIANT_PROJECTION}" failed`);
    },
    timeoutMs,
  );

  it(
    "passes the generated tests when the installed handler starts the first reconcile",
    async () => {
      const directory = await project({ ...declared, lifecycle: { installed: {} } });
      for (const options of ["", "{ subjectId: job }"]) {
        await writeFile(
          join(directory, "src/handlers/lifecycle.installed.ts"),
          await format(
            `import type { LifecycleHandler } from "../generated/handlers.js";
import { projections } from "../generated/projections.js";
const handler: LifecycleHandler<"lifecycle.installed"> = async (ctx) => {
  const { job } = projections.entries;
  await ctx.jobs.start(job, ${options});
};
export default handler;`,
            { parser: "typescript" },
          ),
        );
        const verified = verifyWithoutPlanted(directory);
        expect(verified.status, verified.output).toBe(0);
      }
    },
    timeoutMs,
  );

  it(
    "keeps the table on a Worker with D1",
    async ({ skip }) => {
      if (noWorker) return skip(noWorker);
      const verified = verifyWithoutPlanted(
        await project({
          ...declared,
          actions: { refresh: { start: "projection.entries", calledBy: "A script of the owner." } },
          runtime: "worker",
          store: "d1",
        }),
      );
      expect(verified.status, verified.output).toBe(0);
    },
    timeoutMs,
  );

  it.skipIf(!process.env.CLOCKIFY_TEST_POSTGRES_URL)(
    "keeps the table on Node with PostgreSQL",
    async ({ skip }) => {
      if (noPostgres) return skip(noPostgres);
      const verified = verifyWithoutPlanted(await project({ ...declared, store: "postgres" }));
      expect(verified.status, verified.output).toBe(0);
    },
    timeoutMs,
  );

  it(
    "needs the cron trigger of its Worker for the hourly job",
    { timeout: timeoutMs },
    async () => {
      const directory = await project({ ...declared, runtime: "worker", store: "d1" });
      const file = join(directory, "wrangler.toml");
      const config = await readFile(file, "utf8");
      expect(config).toMatch(/^crons = /m);
      await writeFile(
        file,
        config
          .replace(/0{8}-0{4}-0{4}-0{4}-0{12}/, crypto.randomUUID())
          .replace(/^crons = .*$/m, ""),
      );
      const { checks } = await checkAddonReadiness({ directory, audit: false, planted: false });
      expect(checks.find(({ id }) => id === "deployment")?.message).toBe(
        "Before deployment, add the cron trigger to wrangler.toml.",
      );
    },
  );

  it(
    "checks the plan for the operations that the SDK calls for the projection",
    { timeout: timeoutMs },
    async () => {
      const directory = await project(declared);
      // Every plan has these operations, so the project gets an SDK whose plan matrix refuses one of them.
      const modules = resolve(import.meta.dirname, "../../node_modules");
      const own = join(directory, "node_modules");
      const scope = "@apet97";
      const sdk = "clockify115-sdk";
      await rm(own);
      await mkdir(join(own, scope, sdk), { recursive: true });
      for (const name of await readdir(modules))
        if (name !== scope) await symlink(join(modules, name), join(own, name));
      for (const name of await readdir(join(modules, scope)))
        if (name !== sdk) await symlink(join(modules, scope, name), join(own, scope, name));
      for (const name of await readdir(join(modules, scope, sdk)))
        if (name !== "package.json")
          await symlink(join(modules, scope, sdk, name), join(own, scope, sdk, name));
      const pkg = JSON.parse(await readFile(join(modules, scope, sdk, "package.json"), "utf8")) as {
        exports: Record<string, unknown>;
      };
      pkg.exports["./capabilities"] = "./refusing.cjs";
      await writeFile(join(own, scope, sdk, "package.json"), JSON.stringify(pkg));
      await writeFile(
        join(own, scope, sdk, "refusing.cjs"),
        `exports.canPerform = (operation) => operation === "users.list" ? { reason: "plan_feature_unavailable", requiredPlan: "PRO", requiredFeatures: ["listing"] } : {};`,
      );
      const { checks } = await checkAddonReadiness({ directory, audit: false, planted: false });
      expect(checks.find(({ id }) => id === "plan")).toMatchObject({
        status: "fail",
        message: expect.stringContaining("users.list needs PRO (listing)") as string,
      });
    },
  );

  it("writes the changed handler when the spec declares it later, and keeps the written one", async () => {
    const directory = await project(declared);
    const file = join(directory, "addon.spec.json");
    const spec = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
    await writeFile(
      file,
      JSON.stringify({ ...spec, projections: { entries: { ...entries, changed: {} } } }),
    );
    await expect(checkGeneratedAddon({ directory })).rejects.toThrow(
      "src/handlers/projections.entries.changed.ts",
    );
    await generateFromSpec({ directory });
    const handler = join(directory, "src/handlers/projections.entries.changed.ts");
    expect(await readFile(handler, "utf8")).toContain("change.before and change.after");
    await writeFile(handler, "// mine\n");
    await generateFromSpec({ directory });
    expect(await readFile(handler, "utf8")).toBe("// mine\n");
  });
});
