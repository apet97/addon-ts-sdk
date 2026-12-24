import { spawnSync } from "node:child_process";
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { checkAddonScopes, generateFromSpec } from "create-clockify-addon";
import { handlerFile } from "./readiness-projects";

const check = (directory: string) => checkAddonScopes({ directory });

const examples = resolve(import.meta.dirname, "../../examples");
const ledger = join(examples, "time-ledger");
const importer = join(examples, "migration-kit");
const creator = resolve(
  import.meta.dirname,
  "../../create-clockify-addon/bin/create-clockify-addon.mjs",
);
const timeoutMs = 300_000;

/** A copy of an example in this repository, so its packages resolve, with one change applied. */
async function variant(example: string, change: (at: (name: string) => string) => Promise<void>) {
  const directory = resolve(import.meta.dirname, `../.scopes-${crypto.randomUUID()}`);
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await cp(example, directory, {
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
  "proves the scopes of the examples minimal and complete, through a projection, helpers and aliases",
  async () => {
    const report = await check(ledger);
    expect(report.findings).toEqual([]);
    expect(report.scopes).toEqual({
      declared: ["TIME_ENTRY_READ", "USER_READ"],
      required: ["TIME_ENTRY_READ", "USER_READ"],
    });
    // The SDK makes the calls that the projection needs, and no code of the add-on calls Clockify.
    expect(Object.values(report.slots).flatMap(({ calls }) => calls)).toEqual([]);
    const imported = await check(importer);
    expect(imported.findings).toEqual([]);
    // The page's start action calls the client only through src/lib/clockify.ts.
    expect(imported.slots["components.migrate.actions.start"].calls).toEqual([
      "projects.list",
      "users.list",
    ]);
    const aliased = await variant(importer, (at) =>
      edit(
        at("src/lib/clockify.ts"),
        "  const users = await all(\n    (request) =>\n      clockify.users.list(",
        "  const { users: people } = clockify;\n  const users = await all(\n    (request) =>\n      people.list(",
      ),
    );
    expect((await check(aliased)).ok).toBe(true);
  },
  timeoutMs,
);

it(
  "catches an undeclared call hidden behind a cast in a helper, and the scope it needs",
  async () => {
    const directory = await variant(importer, (at) =>
      edit(
        at("src/lib/clockify.ts"),
        "readUsers(clockify: UserClient): Promise<DestUser[]> {\n",
        'readUsers(clockify: UserClient): Promise<DestUser[]> {\n  await (clockify as any).tags.list({ "page-size": 1 });\n',
      ),
    );
    const report = await check(directory);
    expect(report.ok).toBe(false);
    expect(report.findings.map(({ code, item }) => [code, item])).toEqual([
      ["E_CALL_UNDECLARED", "actions.read"],
      ["E_CALL_UNDECLARED", "actions.preview"],
      ["E_CALL_UNDECLARED", "components.migrate.actions.start"],
      ["E_CALL_UNDECLARED", "jobs.import"],
      ["E_SCOPE_MISSING", "TAG_READ"],
    ]);
    const source = await readFile(join(directory, "src/lib/clockify.ts"), "utf8");
    const line = source.split("\n").findIndex((text) => text.includes("tags.list")) + 1;
    expect(report.findings[0]?.message).toBe(
      `actions.read calls tags.list at src/lib/clockify.ts:${line}, but its uses in addon.spec.json do not list it.`,
    );
    const cli = spawnSync(process.execPath, [creator, directory, "--check"], { encoding: "utf8" });
    expect(cli.status).toBe(1);
    expect(cli.stderr).toContain("E_SCOPE_MISSING The manifest does not request TAG_READ");
  },
  timeoutMs,
);

it(
  "catches an unused scope, an unused operation and a call by computed name",
  async () => {
    const directory = await variant(ledger, async (at) => {
      const spec = JSON.parse(await readFile(at("addon.spec.json"), "utf8"));
      spec.lifecycle.settingsUpdated = { uses: ["projects.list"] };
      await writeFile(
        at("src/handlers/lifecycle.settingsUpdated.ts"),
        'import type { LifecycleHandler } from "../generated/handlers.js";\nconst handler: LifecycleHandler<"lifecycle.settingsUpdated"> = async () => {};\nexport default handler;\n',
      );
      await writeFile(at("addon.spec.json"), JSON.stringify(spec));
      await edit(
        at("src/handlers/lifecycle.statusChanged.ts"),
        'const handler: LifecycleHandler<"lifecycle.statusChanged"> = async (ctx) => {',
        'const handler: LifecycleHandler<"lifecycle.statusChanged"> = async (ctx) => {\n  const name = String(ctx.payload.status);\n  void (ctx.clockify as any)[name];',
      );
    });
    const report = await check(directory);
    expect(report.findings.map(({ code, item }) => [code, item])).toEqual([
      ["E_CALL_DYNAMIC", "lifecycle.statusChanged"],
      ["E_OPERATION_UNUSED", "lifecycle.settingsUpdated"],
      ["E_SCOPE_UNUSED", "PROJECT_READ"],
    ]);
    expect(report.findings[2]?.message).toBe(
      "The manifest requests PROJECT_READ, but no handler calls an operation that needs it.",
    );
  },
  timeoutMs,
);

/** A hook of the ledger that declares `projects.list` and calls it in `code`, which can hide the client from its types. */
const hiding = (code: string) =>
  variant(ledger, async (at) => {
    const spec = JSON.parse(await readFile(at("addon.spec.json"), "utf8"));
    spec.lifecycle.settingsUpdated = { uses: ["projects.list"] };
    await writeFile(at("addon.spec.json"), JSON.stringify(spec));
    await writeFile(
      at("src/handlers/lifecycle.settingsUpdated.ts"),
      `import type { LifecycleHandler } from "../generated/handlers.js";
interface Loose { clockify: any }
interface Own { projects: { list(request: object): PromiseLike<unknown> } }
const request = { "page-size": 1 };
${code}
export default handler;
`,
    );
  });
const HOOK = 'const handler: LifecycleHandler<"lifecycle.settingsUpdated"> = async (ctx) => {';

it.each([
  [
    "a context whose clockify is any",
    `const read = (ctx: Loose) => ctx.clockify.projects.list(request);
${HOOK} await read(ctx); };`,
  ],
  [
    "an unknown context and a variable",
    `const read = async (ctx: unknown) => {
  const client = (ctx as Loose).clockify;
  await client.projects.list(request);
};
${HOOK} await read(ctx); };`,
  ],
  [
    "a parameter that is any, behind a context whose clockify is any",
    `const list = (client: any) => client.projects.list(request);
const read = (ctx: Loose) => list(ctx.clockify);
${HOOK} await read(ctx); };`,
  ],
  [
    "a variable with a type of the project",
    `${HOOK}
  const own = ctx.clockify as unknown as Own;
  await own.projects.list(request);
};`,
  ],
])(
  "sees the call of a declared operation through %s, and one that is not declared",
  async (_, code) => {
    const report = await check(await hiding(code));
    expect(report.findings).toEqual([]);
    expect(report.slots["lifecycle.settingsUpdated"].calls).toEqual(["projects.list"]);
    const undeclared = code.replace("projects.list(request)", "tags.list(request)");
    const other = await check(await hiding(undeclared.replace("Own;", "any;")));
    expect(other.findings.map(({ code, item }) => `${code} ${item}`)).toContain(
      "E_CALL_UNDECLARED lifecycle.settingsUpdated",
    );
  },
  timeoutMs,
);

it(
  "names the place of a call that it cannot connect with the client, and does not say that there is none",
  async () => {
    const report = await check(
      await hiding(`const read = ({ api }: any) => api.projects.list(request);
${HOOK} await read({ api: ctx.clockify }); };`),
    );
    expect(report.findings.map(({ code, item, operation }) => [code, item, operation])).toEqual([
      ["E_CALL_UNFOLLOWED", "lifecycle.settingsUpdated", "projects.list"],
    ]);
    expect(report.findings[0]!.at).toBe("src/handlers/lifecycle.settingsUpdated.ts:5");
    expect(report.findings[0]!.message).toContain("ctx.clockify");
    expect(report.findings[0]!.message).not.toContain("finds no call");
  },
  timeoutMs,
);

it.each([
  ["ctx.clockify", 'await ctx.clockify.tags.list({ "page-size": 1 });'],
  ["a cast", 'await (ctx as any).clockify.tags.list({ "page-size": 1 });'],
  ["a pattern", 'const { clockify } = ctx as any; await clockify.tags.list({ "page-size": 1 });'],
  ["a helper", "await tagsOf(ctx as never);"],
])(
  "refuses a hook without a client that calls Clockify through %s, and names the way out",
  async (_, call) => {
    const directory = await variant(ledger, async (at) => {
      for (const hook of ["installed", "deleted"])
        await writeFile(
          at(`src/handlers/lifecycle.${hook}.ts`),
          `import type { LifecycleHandler } from "../generated/handlers.js";
type Changed = Parameters<LifecycleHandler<"lifecycle.statusChanged">>[0];
const tagsOf = (ctx: Changed) => (ctx.clockify as any).tags.list({ "page-size": 1 });
const handler: LifecycleHandler<"lifecycle.${hook}"> = async (ctx) => {
  void tagsOf;
  ${call}
};
export default handler;
`,
        );
    });
    const { findings } = await check(directory);
    expect(new Set(findings.map(({ code, item }) => `${code} ${item}`))).toEqual(
      new Set([
        "E_HANDLER_INSTALL_CLOCKIFY lifecycle.installed",
        "E_HANDLER_DELETE_CLOCKIFY lifecycle.deleted",
      ]),
    );
    const { message } = findings.find(({ item }) => item === "lifecycle.installed")!;
    expect(message).toContain("Clockify refuses the new installation token until");
    expect(message).toContain('start it with "installed": { "start": "<job>" }');
    const cli = spawnSync(process.execPath, [creator, directory, "--check", "--strict"], {
      encoding: "utf8",
    });
    expect(cli.status).toBe(1);
    expect(cli.stderr).toContain("E_HANDLER_INSTALL_CLOCKIFY");
  },
  timeoutMs,
);

const PAGE = `import { form, html, list, rowPart, table } from "@apet97/clockify-addon-sdk/ui/blocks";
import * as blocks from "@apet97/clockify-addon-sdk/ui/blocks";
import { sql, type SqlDatabase, type SqlRow } from "@apet97/clockify-addon-sdk/stores/sql";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
const read = (db: SqlDatabase) => db.run(sql("SELECT id FROM entries ORDER BY id LIMIT ?", [200]));
const first = (db: SqlDatabase) => db.run(sql("SELECT id FROM entries LIMIT 1"));
const nested = async (db: SqlDatabase) => (await read(db)).map((row) => ({ ...row }));
const TEXT = "SELECT id FROM entries " + "LIMIT 200";
const NEWEST = sql(TEXT);
const query = (db: SqlDatabase, text: string) => db.run(sql(text));
const counted = async (db: SqlDatabase) => ({ rows: await read(db), all: ["a"], total: 340 });
const top = (rows: readonly string[]) => [...rows].sort().slice(0, 200);
const label = (hours: number) => ["a", "b"].map((name) => name + \` is over the limit \${hours} h\`);
async function everyRow(db: SqlDatabase) {
  const rows: SqlRow[] = [];
  for (let offset = 0; ; offset += 500) {
    const part = await db.run(sql("SELECT id FROM entries ORDER BY id LIMIT 500 OFFSET ?", [offset]));
    rows.push(...part);
    if (part.length < 500) return rows;
  }
}
async function batches(db: SqlDatabase) {
  let part: readonly SqlRow[];
  do part = await db.run(sql("SELECT id FROM entries LIMIT 500"));
  while (part.length === 500);
  return part;
}
const own = {
  table({ rows }: { rows: readonly unknown[] }) { return rows.length + " newest"; },
};
const keep = (rows: readonly unknown[]) => rows.filter(Boolean);
const show = (rows: readonly unknown[]) =>
  table({ caption: "Shown", rows, key: String, empty: "None", columns: [] });
const handler: ComponentHandler<"components.panel"> = async (ctx) => {
  const db = ctx.db!;
  const [some, one] = await Promise.all([read(db), first(db)]);
  const ids = some.map(({ id }) => String(id));
  const r = await counted(db);
  const { rows, total } = await counted(db);
  const direct = await db.run(sql("SELECT id FROM entries LIMIT 200"));
  const stored = await ctx.storage.list("rules");
  const shared = { key: String, empty: "None", value: String, label: "l", caption: "c", columns: [] };
  const count = { total };
  const options = { ...shared, items: ids };
  void [own, html, rowPart, form, blocks, some, one, r, rows, direct, stored, count, options];
  return defineComponent({ ...page("components.panel"), body: [BODY] })(ctx);
};
export default handler;
`;

const SPEC = {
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
};

/** The handlers of SPEC beside the page. One that nobody wrote is a finding of its own. */
const written = [
  ["Action", "actions.clear"],
  ["Action", "components.panel.actions.refresh"],
  ["Action", "components.panel.actions.rename"],
  ["Job", "jobs.sweep"],
] as const;

async function paged(body: string, change: object = {}) {
  const directory = resolve(import.meta.dirname, `../.pages-${crypto.randomUUID()}`);
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await generateFromSpec({ directory, spec: { ...SPEC, ...change } as never });
  for (const [type, id] of written)
    await writeFile(
      join(directory, `src/handlers/${id}.ts`),
      handlerFile(type, id, "return { ran: ctx.now() };"),
    );
  const file = join(directory, "src/handlers/components.panel.ts");
  const stub = await readFile(file, "utf8");
  const source = PAGE.replace("BODY", () => body);
  if (body) await writeFile(file, source);
  return { report: await check(directory), stub, source, directory };
}

const codes = ({ report }: Awaited<ReturnType<typeof paged>>) =>
  report.findings.map(({ code, item }) => [code, item]);
const buttons = `form({ id: "a", action: "/actions/rename", fields: [], submit: "a" }),
  form({ id: "b", action: "/actions/sweep", fields: [], submit: "b" }),
  form({ id: "c", action: \`/api/rules/${"${ids[0]}"}/clear\`, fields: [], submit: "c" })`;

it(
  "names each action that no page can call, and the stub of a page draws a form for it",
  async () => {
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
    // A path in a sentence calls nothing.
    const forgotten = await paged(`"See /actions/sweep in the log."`);
    expect(codes(forgotten)).toEqual([
      ["E_ACTION_UNREACHABLE", "actions.sweep"],
      ["E_ACTION_UNREACHABLE", "actions.clear"],
      ["E_ACTION_UNREACHABLE", "components.panel.actions.rename"],
    ]);
    expect(forgotten.report.findings[0]?.message).toBe(
      'actions.sweep has no button, and no code names its path /actions/sweep, so nobody can call it. Draw a form with action: "/actions/sweep" on a page. An action that needs no fields gets a button when you move it under the actions of a component. When only a caller outside the pages uses the action, name that caller in calledBy of the action in addon.spec.json.',
    );
  },
  timeoutMs,
);

it(
  "asks an add-on without a page for the caller of its action, and nowhere for a component",
  async () => {
    const routes = async (sweep: object) => {
      const directory = resolve(import.meta.dirname, `../.routes-${crypto.randomUUID()}`);
      onTestFinished(() => rm(directory, { recursive: true, force: true }));
      const spec = { ...SPEC, components: {}, actions: { sweep }, views: { rows: {} } };
      await generateFromSpec({ directory, spec: spec as never });
      const { findings } = await check(directory);
      return findings
        .filter(({ code }) => code !== "E_HANDLER_STUB")
        .map(({ code, item, message }) => [code, item, message]);
    };
    expect(await routes({})).toEqual([
      [
        "E_ACTION_UNREACHABLE",
        "actions.sweep",
        "actions.sweep has no button, and no code names its path /actions/sweep, so nobody can call it. The add-on has no page, and an action needs none: name its caller in calledBy of the action in addon.spec.json. When a person must start it in Clockify, declare a component and move the action under its actions.",
      ],
    ]);
    expect(await routes({ calledBy: "The night script of the customer calls it." })).toEqual([]);
    const skill = resolve(import.meta.dirname, "../../create-clockify-addon/skill");
    expect(await readFile(join(skill, "SKILL.md"), "utf8")).toContain(
      "A view or an action needs no component",
    );
    const fields = await readFile(join(skill, "references/spec.md"), "utf8");
    for (const name of ["actions", "views"])
      expect(fields).toMatch(new RegExp(`^.*\\b${name}\\b.*They need no component\\.`, "m"));
  },
  timeoutMs,
);

it(
  "follows a path that a page builds, and takes a caller outside the pages from the spec",
  async () => {
    const drawn = (action: string) => `form({ id, action: ${action}, fields: [], submit: "Go" })`;
    const clear = 'html`<form action="/api/rules/7/clear"></form>`';
    const loop = `...["rename", "sweep"].map((id) => ${drawn("`/actions/${id}`")}), ${clear}`;
    expect(codes(await paged(loop))).toEqual([]);
    // The list names only one of the two actions.
    const one = `...["rename"].map((id) => ${drawn("`/actions/${id}`")}), ${clear}`;
    expect(codes(await paged(one))).toEqual([["E_ACTION_UNREACHABLE", "actions.sweep"]]);
    // The code does not say which IDs it reads, so it can call both.
    const read = `...ids.map((id) => ${drawn("`/actions/${id}`")}), ${clear}`;
    expect(codes(await paged(read))).toEqual([]);
    const joined = `...["x"].map((id) => ${drawn("'/actions/' + 'sweep'")}), ${clear}`;
    expect(codes(await paged(joined))).toEqual([
      ["E_ACTION_UNREACHABLE", "components.panel.actions.rename"],
    ]);
    const calledBy = "The night script of the customer calls it with a session.";
    const named = await paged(joined, {
      components: {
        panel: { type: "sidebar", actions: { rename: { calledBy }, refresh: { calledBy } } },
      },
    });
    expect(codes(named)).toEqual([]);
    const pages = await readFile(join(named.directory, "src/generated/pages.ts"), "utf8");
    expect(pages).not.toContain("/actions/refresh");
  },
  timeoutMs,
);

it(
  "finds a table or list that gets only some of the rows and does not say so",
  async () => {
    const list = (items: string) => `list({ ...shared, items: ${items} })`;
    const table = (rows: string, more = "") => `table({ ...shared, rows: ${rows}${more} })`;
    const cut = [
      list("ids"),
      list('["a", "b"].slice(0, 1)'),
      list('[...["a", "b"].slice(0, 1)]'),
      list('top(["a", "b"])'),
      list("stored.items"),
      list("(await ctx.storage.list('rules', { limit: 500 })).items"),
      table("await nested(db)"),
      table("direct"),
      table("await db.run(NEWEST)"),
      table('await query(db, "SELECT id FROM entries LIMIT 5")'),
      table("rows"),
      table("r.rows"),
      table("keep(some)"),
      table("ids.length ? direct : []"),
      "blocks.list({ ...shared, items: ids })",
      "list(options)",
    ];
    const whole = [
      table("rows", ", total: 340"),
      table("rows", ", ...count"),
      table("rows", ", total"),
      list("one.map(String)"),
      list('["2026-01-01".slice(0, 4)]'),
      list("label(8)"),
      list("r.all"),
      "own.table({ rows: ids })",
      table("await everyRow(db)"),
      table("await batches(db)"),
      table('keep(["a"])'),
      table('await query(db, "SELECT id FROM entries")'),
    ];
    const { report, source } = await paged(
      `${buttons}, show(some), show(["a"]),\n${[...cut, ...whole].join(",\n")}`,
    );
    const lines = source.split("\n");
    const start = lines.findIndex((line) => line.startsWith(cut[0]!));
    const marked = report.findings.map(({ code, at }) => {
      expect(code).toBe("E_ROWS_CUT");
      return Number(at?.split(":")[1]) - 1;
    });
    expect(cut.filter((_, index) => !marked.includes(start + index))).toEqual([]);
    expect(whole.filter((_, index) => marked.includes(start + cut.length + index))).toEqual([]);
    // One of its two callers gives show a part of the rows.
    expect(marked).toContain(lines.findIndex((line) => line.startsWith("const show")) + 1);
    expect(report.findings[0]?.message).toMatch(
      /^The \w+ at src\/handlers\/components\.panel\.ts:\d+ gets only some of the rows \(.*\) and does not say so\. Read all rows/,
    );
  },
  timeoutMs,
);
