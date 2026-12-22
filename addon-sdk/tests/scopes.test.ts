import { spawnSync } from "node:child_process";
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { checkAddonScopes, generateFromSpec } from "create-clockify-addon";

const check = (directory: string) => checkAddonScopes({ directory });

const examples = resolve(import.meta.dirname, "../../examples");
const ledger = join(examples, "time-ledger");
const creator = resolve(
  import.meta.dirname,
  "../../create-clockify-addon/bin/create-clockify-addon.mjs",
);
const timeoutMs = 60_000;

/** A copy of the full-feature example beside it, so its packages resolve, with one change applied. */
async function variant(change: (at: (name: string) => string) => Promise<void>) {
  const directory = join(examples, `.scopes-${crypto.randomUUID()}`);
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await cp(ledger, directory, {
    recursive: true,
    filter: (source) => !source.includes("node_modules"),
  });
  const at = (name: string) => join(directory, name);
  await change(at);
  return directory;
}

async function edit(file: string, from: string, to: string) {
  const source = await readFile(file, "utf8");
  expect(source).toContain(from);
  await writeFile(file, source.replace(from, to));
}

it(
  "proves the full-feature example's scopes minimal and complete, through helpers and aliases",
  async () => {
    const report = await check(ledger);
    expect(report.findings).toEqual([]);
    expect(report.scopes).toEqual({
      declared: ["TIME_ENTRY_READ", "USER_READ", "WORKSPACE_READ"],
      required: ["TIME_ENTRY_READ", "USER_READ", "WORKSPACE_READ"],
    });
    // The jobs call the client only through src/lib/sync.ts.
    expect(report.slots["jobs.reconcile"].calls).toEqual(["timeEntries.listForUser", "users.list"]);
    const aliased = await variant((at) =>
      edit(
        at("src/handlers/lifecycle.installed.ts"),
        "const workspace = await ctx.clockify.workspaces.get();",
        "const { workspaces } = ctx.clockify;\n  const workspace = await workspaces.get();",
      ),
    );
    expect((await check(aliased)).ok).toBe(true);
  },
  timeoutMs,
);

it(
  "catches an undeclared call hidden behind a cast in a helper, and the scope it needs",
  async () => {
    const directory = await variant((at) =>
      edit(
        at("src/lib/sync.ts"),
        "  const ids: string[] = [];",
        "  await (clockify as any).projects.list({});\n  const ids: string[] = [];",
      ),
    );
    const report = await check(directory);
    expect(report.ok).toBe(false);
    expect(report.findings.map(({ code, item }) => [code, item])).toEqual([
      ["E_CALL_UNDECLARED", "jobs.reconcile"],
      ["E_CALL_UNDECLARED", "jobs.backfill"],
      ["E_SCOPE_MISSING", "PROJECT_READ"],
    ]);
    expect(report.findings[0]?.message).toBe(
      "jobs.reconcile calls projects.list at src/lib/sync.ts:24, but its uses in addon.spec.json do not list it.",
    );
    const cli = spawnSync(process.execPath, [creator, directory, "--check"], { encoding: "utf8" });
    expect(cli.status).toBe(1);
    expect(cli.stderr).toContain("E_SCOPE_MISSING The manifest does not request PROJECT_READ");
  },
  timeoutMs,
);

it(
  "catches an unused scope, an unused operation and a call by computed name",
  async () => {
    const directory = await variant(async (at) => {
      const spec = JSON.parse(await readFile(at("addon.spec.json"), "utf8"));
      spec.lifecycle.installed.uses.push("projects.list");
      await writeFile(at("addon.spec.json"), JSON.stringify(spec));
      await edit(
        at("src/handlers/lifecycle.statusChanged.ts"),
        'const handler: LifecycleHandler<"lifecycle.statusChanged"> = async (ctx) => {',
        'const handler: LifecycleHandler<"lifecycle.statusChanged"> = async (ctx) => {\n  const name = String(ctx.payload.status);\n  void (ctx.clockify as any)[name];',
      );
    });
    const report = await check(directory);
    expect(report.findings.map(({ code, item }) => [code, item])).toEqual([
      ["E_OPERATION_UNUSED", "lifecycle.installed"],
      ["E_CALL_DYNAMIC", "lifecycle.statusChanged"],
      ["E_SCOPE_UNUSED", "PROJECT_READ"],
    ]);
    expect(report.findings[2]?.message).toBe(
      "The manifest requests PROJECT_READ, but no handler calls an operation that needs it.",
    );
  },
  timeoutMs,
);

const PAGE = `import { form, list, rowPart, table } from "@apet97/clockify-addon-sdk/ui/blocks";
import { sql, type SqlDatabase } from "@apet97/clockify-addon-sdk/stores/sql";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
const read = (db: SqlDatabase) => db.run(sql("SELECT id FROM entries ORDER BY id LIMIT ?", [200]));
const first = (db: SqlDatabase) => db.run(sql("SELECT id FROM entries LIMIT 1"));
const show = (rows: readonly { id?: unknown }[]) =>
  table({ caption: "Shown", rows, key: String, empty: "None", columns: [] });
const handler: ComponentHandler<"components.panel"> = async (ctx) => {
  const [some, one] = await Promise.all([read(ctx.db!), first(ctx.db!)]);
  const ids = some.map(({ id }) => String(id));
  const shared = { key: String, empty: "None", value: String };
  return defineComponent({ ...page("components.panel"), body: [BODY] })(ctx);
};
export default handler;
`;

async function paged(body: string) {
  const directory = join(examples, `.pages-${crypto.randomUUID()}`);
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await generateFromSpec({
    directory,
    spec: {
      specVersion: 2,
      key: "paged",
      name: "Paged",
      description: "Shows entries.",
      runtime: "node",
      store: "sqlite",
      components: {
        panel: {
          type: "sidebar",
          actions: { refresh: {}, rename: { body: { name: "string", note: "string?" } } },
        },
      },
      actions: { sweep: { start: "sweep" }, clear: { path: "/api/rules/:id/clear" } },
      jobs: { sweep: {} },
    } as never,
  });
  const file = join(directory, "src/handlers/components.panel.ts");
  const stub = await readFile(file, "utf8");
  if (body) await writeFile(file, PAGE.replace("BODY", body));
  return { report: await check(directory), stub, directory };
}

it(
  "names each action that no page can call, and the stub of a page draws a form for it",
  async () => {
    const buttons = `form({ id: "a", action: "/actions/rename", fields: [], submit: "a" }),
      form({ id: "b", action: "/actions/sweep", fields: [], submit: "b" }),
      form({ id: "c", action: \`/api/rules/\${ids[0]}/clear\`, fields: [], submit: "c" })`;
    const codes = ({ report }: Awaited<ReturnType<typeof paged>>) =>
      report.findings.map(({ code, item }) => [code, item]);
    expect(codes(await paged(buttons))).toEqual([]);
    const none = await paged("");
    expect(none.stub).toContain('action: "/actions/rename"');
    expect(none.stub).toContain('name: "Note", value: ""');
    expect(none.stub).toContain('action: "/actions/sweep"');
    expect(none.stub).not.toContain("/actions/refresh");
    // The stub cannot fill a path parameter, so that action stays open until the page is written.
    expect(none.report.findings.map(({ item, stub }) => [item, stub])).toEqual([
      ["actions.clear", true],
    ]);
    const pages = await readFile(join(none.directory, "src/generated/pages.ts"), "utf8");
    expect(pages).toContain('["Refresh", "/actions/refresh"]');
    // Its button would send no name, so the action would always refuse it.
    expect(pages).not.toContain("/actions/rename");
    const forgotten = await paged(`"Nothing to press."`);
    expect(codes(forgotten)).toEqual([
      ["E_ACTION_UNREACHABLE", "actions.sweep"],
      ["E_ACTION_UNREACHABLE", "actions.clear"],
      ["E_ACTION_UNREACHABLE", "components.panel.actions.rename"],
    ]);
    expect(forgotten.report.findings[0]?.message).toBe(
      'actions.sweep has no button, and no code names its path /actions/sweep, so nobody can call it. Draw a form with action: "/actions/sweep" on a page. An action that needs no fields gets a button when you move it under the actions of a component.',
    );
  },
  timeoutMs,
);

it(
  "finds a table or list that gets only some of the rows and does not say so",
  async () => {
    const calls = `"/actions/rename /actions/sweep /api/rules/1/clear"`;
    const cuts = async (body: string) =>
      (await paged(`${calls}, ${body}`)).report.findings.map(({ code }) => code);
    const cut = ["E_ROWS_CUT"];
    const listed = (items: string, more = "") =>
      `list({ ...shared, label: "l", items: ${items}${more} })`;
    const results = [];
    for (const [body, expected] of [
      [listed("ids"), cut],
      [listed('["a", "b"].slice(0, 1)'), cut],
      ["show(some)", cut],
      [listed("ids", ", total: 340"), []],
      [listed("one.map(String)"), []],
      [listed('["2026-01-01".slice(0, 4)]'), []],
    ] as const)
      results.push([await cuts(body), expected]);
    for (const [found, expected] of results) expect(found).toEqual(expected);
    const { report } = await paged(`${calls}, show(some)`);
    expect(report.findings[0]?.message).toMatch(
      /^The table at src\/handlers\/components\.panel\.ts:\d+ gets only some of the rows \(.*\) and does not say so\. Give total/,
    );
  },
  timeoutMs,
);
