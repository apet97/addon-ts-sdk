import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { checkAddonScopes, findAddonImpact } from "create-clockify-addon";

const repository = resolve(import.meta.dirname, "../..");
const examples = join(repository, "examples");
/** The projects that a test makes are here and not in examples/, which other tests list at the same time. */
const kit = join(repository, "addon-sdk");
const creatorBin = join(repository, "create-clockify-addon/bin/create-clockify-addon.mjs");
/** Two steps of a real report: `run.mjs --twin` of clockify-ts-sdk's drift check with one planted claim. */
const driftReport = join(import.meta.dirname, "fixtures/drift-report.json");

const impactIn = (cwd: string, ...args: string[]) =>
  spawnSync(process.execPath, [creatorBin, ...args], { encoding: "utf8", cwd });
const impact = (...args: string[]) => impactIn(examples, ...args);

/** The source line that a use names. */
async function lineOf(directory: string, at: string) {
  const [file, line] = at.split(":");
  return (await readFile(join(directory, file!), "utf8")).split("\n")[Number(line) - 1];
}

/** A copy of an example in this repository, so that its packages resolve. */
async function copy(example: string) {
  const directory = join(kit, `.impact-${crypto.randomUUID()}`);
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await cp(join(examples, example), directory, {
    recursive: true,
    filter: (source) => !source.includes("node_modules"),
  });
  return directory;
}

/** An add-on with these parts in its spec, and a handler with the client of short-entries for each code. */
async function addonWith(
  spec: object,
  handlers: Record<string, string>,
  lib: Record<string, string> = {},
) {
  const directory = await copy("short-entries");
  await writeFile(
    join(directory, "addon.spec.json"),
    JSON.stringify({
      specVersion: 2,
      key: "probe",
      name: "Probe",
      description: "Holds call shapes.",
      runtime: "node",
      store: "sqlite",
      ...spec,
    }),
  );
  for (const [id, body] of Object.entries(handlers))
    await writeFile(
      join(directory, `src/handlers/${id}.ts`),
      `import { timeEntriesIn, userNames } from "@apet97/clockify-addon-sdk/define";
import type { WebhookHandler } from "../generated/handlers.js";
import { api } from "../lib/read.js";
const handler: WebhookHandler<"webhooks.entries"> = ${body};
export default handler;
`,
    );
  await writeFile(
    join(directory, "src/lib/read.ts"),
    `import type { BridgeWorkspace } from "@apet97/clockify-addon-sdk/clockify115";
type Client = BridgeWorkspace<"timeEntries.get">;
export const readEntry = (clockify: Client) => clockify.timeEntries.get({ timeEntryId: "e" });
const other = async (_clockify: Client) => undefined;
export const api = { readEntry, other };
`,
  );
  for (const [name, text] of Object.entries(lib))
    await writeFile(join(directory, `src/lib/${name}.ts`), text);
  return directory;
}

const entry = '{ timeEntryId: "e" }';
/** Forms of a call that TypeScript accepts, with the text of the line that makes the call. */
const shapes: Record<string, [body: string, line: string]> = {
  literalMethod: [
    `async (ctx) => void (await ctx.clockify.timeEntries["get"](${entry}))`,
    '["get"]',
  ],
  literalResource: [
    `async (ctx) => void (await ctx.clockify["timeEntries"]["get"](${entry}))`,
    '["timeEntries"]',
  ],
  nestedPattern: [
    `async (ctx) => {
  const { timeEntries: { get } } = ctx.clockify;
  await get(${entry});
}`,
    "{ get }",
  ],
  literalPattern: [
    `async (ctx) => {
  const { "timeEntries": entries } = ctx.clockify;
  await entries.get(${entry});
}`,
    "entries.get",
  ],
  parameterPattern: [
    `async ({ clockify: { timeEntries: { get } } }) => void (await get(${entry}))`,
    "{ get }",
  ],
  restPattern: [
    `async (ctx) => {
  const { ...entries } = ctx.clockify.timeEntries;
  await entries.get(${entry});
}`,
    "entries.get",
  ],
  castResource: [
    `async (ctx) => {
  const { timeEntries } = ctx.clockify as any;
  await timeEntries.get(${entry});
}`,
    "timeEntries.get",
  ],
  castVariable: [
    `async (ctx) => {
  const entries = (ctx.clockify as any).timeEntries;
  await entries.get(${entry});
}`,
    "entries.get",
  ],
  libraryObject: [
    "async (ctx) => void (await api.readEntry(ctx.clockify))",
    "export const readEntry",
  ],
  libraryLiteral: [
    'async (ctx) => void (await api["readEntry"](ctx.clockify))',
    "export const readEntry",
  ],
  libraryPattern: [
    `async (ctx) => {
  const { readEntry } = api;
  await readEntry(ctx.clockify);
}`,
    "export const readEntry",
  ],
  dynamicImport: [
    `async (ctx) => {
  const { readEntry } = await import("../lib/read.js");
  await readEntry(ctx.clockify);
}`,
    "export const readEntry",
  ],
  dynamicThen: [
    `async (ctx) => void (await import("../lib/read.js").then(({ readEntry }) => readEntry(ctx.clockify)))`,
    "export const readEntry",
  ],
  patternInLibrary: [
    `async (ctx) => void (await (await import("../lib/taken.js")).again(ctx.clockify))`,
    "export const readEntry",
  ],
};
const taken = {
  taken: `import { api } from "./read.js";
const { readEntry } = api;
export const again = (clockify: Parameters<typeof readEntry>[0]) => readEntry(clockify);
`,
};

describe("which add-ons and handlers use an operation", { timeout: 300_000 }, () => {
  it("names the examples that use the drifted operation of a drift report", async () => {
    // Every example passes the strict scope check, so its spec lists each operation it calls.
    const expected: string[] = [];
    for (const name of await readdir(examples)) {
      const spec = await readFile(join(examples, name, "addon.spec.json"), "utf8").catch(() => "");
      if (spec.includes('"projects.create"')) expected.push(join(examples, name));
    }
    expect(expected).toContain(join(examples, "migration-kit"));

    const { status, stdout } = impact(examples, "--impact", `@${driftReport}`, "--json");
    expect(status).toBe(0);
    const report = JSON.parse(stdout);
    // projects.list passed its checks in the same report, so it is not named.
    expect(report.operations).toEqual([
      {
        operation: "projects.create",
        request: "POST /workspaces/{workspaceId}/projects",
        effect: "create",
        write: true,
        scope: "PROJECT_WRITE",
        drift: ["nullable of response.costRate: expected non-null, observed null on 1/1"],
      },
    ]);
    const using = report.addons.filter(({ uses }: any) => uses.length);
    expect(using.map(({ directory }: any) => directory)).toEqual(expected);
    const kit = using.find(({ key }: any) => key === "migration-kit");
    expect(kit.uses).toEqual([
      {
        handler: "jobs.import",
        file: "src/handlers/jobs.import.ts",
        trigger: "job, started on demand",
        operation: "projects.create",
        at: expect.stringMatching(/^src\/lib\/clockify\.ts:\d+$/),
        may: false,
      },
    ]);
    expect(await lineOf(kit.directory, kit.uses[0].at)).toContain("projects.create");
  });

  it("finds a read that a helper of the kit hides, with the handlers that reach it", async () => {
    const directory = join(examples, "approval-payroll");
    const { addons } = await findAddonImpact({
      directory,
      operations: ["timeEntries.listForUser", "users.list"],
    });
    const [addon] = addons;
    if ("error" in addon) throw new Error("not checked");
    const hidden = addon.uses.filter(({ via }) => via === "timeEntriesIn");
    expect(hidden.map(({ handler, operation, may }) => [handler, operation, may]).sort()).toEqual([
      ["jobs.export", "timeEntries.listForUser", false],
      ["jobs.export", "users.list", true],
      ["jobs.prepare", "timeEntries.listForUser", false],
      ["jobs.prepare", "users.list", true],
      ["jobs.reconcile", "timeEntries.listForUser", false],
      ["jobs.reconcile", "users.list", true],
      // Its `uses` has no users.list, so the client would refuse the helper's optional call.
      ["webhooks.entries", "timeEntries.listForUser", false],
    ]);
    expect(await lineOf(directory, hidden[0]!.at)).toContain("timeEntriesIn(");
    expect(hidden.find(({ handler }) => handler === "jobs.reconcile")?.trigger).toBe(
      "job, every hour",
    );
  });

  it("reports what the code cannot show, and a project it cannot read, instead of an empty answer", async () => {
    const directory = await copy("short-entries");
    const handler = join(directory, "src/handlers/webhooks.entries.ts");
    const source = await readFile(handler, "utf8");
    const read = "deliveredEntry(ctx.clockify, ctx)";
    expect(source).toContain(read);
    await writeFile(
      handler,
      source.replace(read, "(ctx.clockify as any).timeEntries[String('get')]({ timeEntryId: id })"),
    );
    const { addons } = await findAddonImpact({ directory, operations: ["timeEntries.get"] });
    expect(addons).toMatchObject([
      {
        uses: [],
        declared: [{ handler: "webhooks.entries", operation: "timeEntries.get" }],
        unresolved: [
          { handler: "webhooks.entries", at: expect.stringMatching(/webhooks\.entries\.ts:\d+$/) },
        ],
      },
    ]);

    const folder = await mkdtemp(join(tmpdir(), "impact-"));
    onTestFinished(() => rm(folder, { recursive: true, force: true }));
    await mkdir(join(folder, "broken"));
    await writeFile(join(folder, "broken/addon.spec.json"), "{");
    const broken = impact(folder, "--impact", "tags.create");
    expect(broken.status).toBe(1);
    expect(broken.stdout).toContain("broken: not checked.");
  });

  it("finds a call in each form that names the operation, and the scope check accepts these forms", async () => {
    const uses = ["timeEntries.get"];
    const directory = await addonWith(
      {
        actions: {
          ...Object.fromEntries(
            Object.keys(shapes).map((id) => [id, { accessLevel: "ADMINS", uses }]),
          ),
          twoForms: { accessLevel: "ADMINS", uses },
          helperValue: { accessLevel: "ADMINS", uses: ["users.list"] },
          otherMember: { accessLevel: "ADMINS" },
          onlyImported: { accessLevel: "ADMINS" },
        },
      },
      {
        ...Object.fromEntries(
          Object.entries(shapes).map(([id, [body]]) => [`actions.${id}`, body]),
        ),
        "actions.twoForms": `async (ctx) => {
  await ctx.clockify.timeEntries.get(${entry});
  await ctx.clockify.timeEntries["get"](${entry});
}`,
        "actions.helperValue":
          "async (ctx) => void (await Promise.all([ctx.clockify as any].map(userNames)))",
        // Neither the other member of the object nor an import alone is a call.
        "actions.otherMember": "async (ctx) => void (await api.other(ctx.clockify))",
        "actions.onlyImported": "async () => undefined",
      },
      taken,
    );
    const { addons } = await findAddonImpact({
      directory,
      operations: ["timeEntries.get", "users.list"],
    });
    const [addon] = addons;
    if ("error" in addon) throw new Error(`not checked: ${addon.error}`);
    const lines: Record<string, string[]> = {};
    for (const { handler, operation, at } of addon.uses)
      (lines[handler] ??= []).push(`${operation} ${(await lineOf(directory, at)).trim()}`);
    for (const [id, [, line]] of Object.entries(shapes))
      expect(lines[`actions.${id}`], id).toEqual([
        expect.stringMatching(
          new RegExp(`^timeEntries\\.get .*${line.replace(/[[\]{}.]/g, "\\$&")}`),
        ),
      ]);
    expect(lines["actions.twoForms"]).toHaveLength(2);
    expect(lines["actions.helperValue"]).toEqual([
      expect.stringMatching(/^users\.list .*map\(userNames\)/),
    ]);
    expect(Object.keys(lines)).toHaveLength(Object.keys(shapes).length + 2);
    expect(addon).toMatchObject({ declared: [], unresolved: [] });

    // No page draws a button for these actions.
    const { findings } = await checkAddonScopes({ directory });
    expect(findings.filter(({ code }) => code !== "E_ACTION_UNREACHABLE")).toEqual([]);
  });

  it("prints each handler with its trigger, its calls and what the tool did not find", async () => {
    const uses = ["timeEntries.get"];
    const direct = `async (ctx) => void (await ctx.clockify.timeEntries.get(${entry}))`;
    const directory = await addonWith(
      {
        lifecycle: { statusChanged: { uses }, installed: { start: "lone" } },
        components: {
          review: {
            type: "sidebar",
            label: "Review",
            accessLevel: "ADMINS",
            uses,
            actions: {
              save: { accessLevel: "ADMINS", uses: ["tags.create"] },
              fill: { accessLevel: "ADMINS", start: "fill" },
            },
          },
        },
        actions: { tidy: { accessLevel: "ADMINS", uses } },
        settings: { kind: "hosted", uses },
        webhooks: { entries: { events: ["TIMER_STOPPED", "TIME_ENTRY_UPDATED"], uses } },
        jobs: {
          sweep: { every: "hour", uses: ["timeEntries.listForUser", "users.list"] },
          fill: { uses },
          lone: { uses },
        },
        links: { sheet: { title: "Sheet", uses, submit: true } },
      },
      {
        "lifecycle.statusChanged": direct,
        "components.review": direct,
        "components.review.actions.save":
          'async (ctx) => void (await (ctx.clockify as any).tags.create({ name: "t" }))',
        "actions.tidy":
          "async (ctx) => void (await (ctx.clockify as any).timeEntries[String(ctx.event)]())",
        settings: `async (ctx) => {
  const client: any = ctx.clockify;
  await client.timeEntries.get(${entry});
}`,
        "webhooks.entries": direct,
        "jobs.sweep":
          "async (ctx) => { for await (const _ of (timeEntriesIn as any)(ctx.clockify, {})); for await (const _ of timeEntriesIn(ctx.clockify as any, {} as any)); }",
        "jobs.fill": direct,
        "jobs.lone": direct,
        "links.sheet": direct,
        "links.sheet.submit": direct,
      },
    );
    const folder = basename(directory);
    const run = impactIn(kit, folder, "--impact", "timeEntries.get, tags.create,users.list");
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    const [facts, addon, end] = run.stdout.trimEnd().split("\n\n");
    expect(facts!.split("\n")).toEqual([
      "tags.create: POST /workspaces/{workspaceId}/tags, write (create), scope TAG_WRITE.",
      "timeEntries.get: GET /workspaces/{workspaceId}/time-entries/{timeEntryId}, read, scope TIME_ENTRY_READ.",
      "users.list: GET /workspaces/{workspaceId}/users, read, scope USER_READ.",
    ]);
    const [title, ...lines] = addon!.split("\n");
    expect(title).toBe(`probe (${folder})`);
    const at = (id: string, line = 4) => `${folder}/src/handlers/${id}.ts:${line}`;
    const read = (id: string) => `    read  timeEntries.get at ${at(id)}`;
    const blocks = lines.join("\n").split(/\n(?= {2}\S)/);
    expect(blocks.toSorted()).toEqual(
      [
        `  lifecycle.statusChanged (lifecycle event)\n${read("lifecycle.statusChanged")}`,
        `  components.review (page, sidebar)\n${read("components.review")}`,
        `  components.review.actions.save (action of the page components.review)\n    write  tags.create at ${at("components.review.actions.save")}`,
        `  webhooks.entries (webhook on TIMER_STOPPED, TIME_ENTRY_UPDATED)\n${read("webhooks.entries")}`,
        `  jobs.sweep (job, every hour)\n    read  users.list at ${at("jobs.sweep")}, through timeEntriesIn, for some inputs only`,
        `  jobs.fill (job, started by components.review.actions.fill)\n${read("jobs.fill")}`,
        `  jobs.lone (job, started by lifecycle.installed)\n${read("jobs.lone")}`,
        `  links.sheet (link page)\n${read("links.sheet")}`,
        `  links.sheet.submit (form of a link page)\n${read("links.sheet.submit")}`,
        // A variable of type any that starts as ctx.clockify is still the client.
        `  settings (settings page)\n    read  timeEntries.get at ${at("settings", 6)}`,
        "  actions.tidy lists timeEntries.get in uses, but no call was found. Read the handler.",
        `  actions.tidy picks an operation by a computed name at ${at("actions.tidy")}. Read that line.`,
      ].toSorted(),
    );
    expect(end).toBe("1 of 1 add-ons uses them.");

    // Without a call that the tool sees, the last line does not say that the add-on is free of the operation.
    const settings = join(directory, "src/handlers/settings.ts");
    await writeFile(
      settings,
      (await readFile(settings, "utf8")).replace("timeEntries.get(", 'timeEntries["ge" + "t"]('),
    );
    await writeFile(
      join(directory, "addon.spec.json"),
      JSON.stringify({
        ...JSON.parse(await readFile(join(directory, "addon.spec.json"), "utf8")),
        ...{ lifecycle: {}, components: {}, webhooks: {}, jobs: {}, links: {}, actions: {} },
      }),
    );
    expect(
      impactIn(kit, folder, "--impact", "timeEntries.get").stdout.trimEnd().split("\n\n").at(-1),
    ).toBe("0 of 1 add-ons use it. 1 more can use it: read the lines above.");
  });

  it("names a projection for the calls that the SDK makes to keep it, and its handlers by what runs them", async () => {
    const uses = ["projects.get"];
    const read =
      'async (ctx) => void (await (ctx.clockify as any).projects.get({ projectId: "p" }))';
    const directory = await addonWith(
      {
        projections: {
          entries: {
            source: "timeEntries",
            running: false,
            changed: { uses },
            reconciled: { uses },
          },
        },
      },
      { "projections.entries.changed": read, "projections.entries.reconciled": read },
    );
    const folder = basename(directory);
    const run = impactIn(kit, folder, "--impact", "projects.get,timeEntries.listForUser");
    expect(run.status, run.stderr).toBe(0);
    const [, addon, end] = run.stdout.trimEnd().split("\n\n");
    expect(addon!.split("\n")).toEqual([
      `probe (${folder})`,
      "  projections.entries.changed (webhook of projections.entries)",
      `    read  projects.get at ${folder}/src/handlers/projections.entries.changed.ts:4`,
      "  projections.entries.reconciled (hourly job of projections.entries)",
      `    read  projects.get at ${folder}/src/handlers/projections.entries.reconciled.ts:4`,
      "  projections.entries (webhooks and hourly job of the SDK)",
      `    read  timeEntries.listForUser at ${folder}/addon.spec.json, through defineProjection`,
    ]);
    expect(end).toBe("1 of 1 add-ons uses them.");
  });

  it("answers for the known operations of a report that also names one the client does not have", async () => {
    const report = JSON.parse(await readFile(driftReport, "utf8"));
    const drifted = report.steps[1];
    report.steps.push(
      { ...drifted, action: "projects.archiveAll" },
      {
        action: "tags.list",
        checks: [{ check: "status", result: "inconclusive", expected: [200], observed: null }],
      },
    );
    const folder = await mkdtemp(join(tmpdir(), "impact-"));
    onTestFinished(() => rm(folder, { recursive: true, force: true }));
    const file = join(folder, "drift-report.json");
    await writeFile(file, JSON.stringify(report));

    const run = impact("migration-kit", "--impact", `@${file}`);
    expect(run.status, run.stderr).toBe(0);
    const [facts, addon, end] = run.stdout.trimEnd().split("\n\n");
    expect(facts!.split("\n").slice(0, 3)).toEqual([
      expect.stringMatching(
        /drift-report\.json: drift\. Drifted: projects\.archiveAll, projects\.create\.$/,
      ),
      "Not checked, because the installed client does not know them: projects.archiveAll.",
      "Not judged by the report: tags.list.",
    ]);
    expect(facts).toContain("  drift  nullable of response.costRate: expected non-null");
    expect(addon).toContain("write  projects.create at migration-kit/src/lib/clockify.ts:");
    expect(end).toBe("1 of 1 add-ons uses it.");
  });

  it("takes an operation from a later project when the client of the first one does not know it", async () => {
    const folder = join(kit, `.impact-${crypto.randomUUID()}`);
    onTestFinished(() => rm(folder, { recursive: true, force: true }));
    const old = join(folder, "a/node_modules/@apet97/clockify115-sdk");
    await mkdir(old, { recursive: true });
    await writeFile(
      join(old, "package.json"),
      '{ "name": "@apet97/clockify115-sdk", "exports": { "./addon-scopes": "./scopes.cjs" } }',
    );
    await writeFile(join(old, "scopes.cjs"), "exports.ADDON_SCOPE_OPERATIONS = [];");
    const spec = join(examples, "short-entries/addon.spec.json");
    await cp(spec, join(folder, "a/addon.spec.json"));
    await cp(join(examples, "short-entries"), join(folder, "b"), {
      recursive: true,
      filter: (source) => !source.includes("node_modules"),
    });
    const { operations, addons } = await findAddonImpact({
      directory: folder,
      operations: ["timeEntries.get"],
    });
    expect(operations).toMatchObject([{ operation: "timeEntries.get", write: false }]);
    expect(addons).toMatchObject([
      { error: expect.any(String) },
      { uses: [{ handler: "webhooks.entries" }] },
    ]);
  });

  it("refuses an unknown operation, a file that is no drift report and a folder without add-ons", async () => {
    const directory = join(examples, "short-entries");
    await expect(
      findAddonImpact({ directory, operations: ["projects.make"] }),
    ).rejects.toMatchObject({ code: "E_OPERATION_UNKNOWN", item: "projects.make" });
    await expect(
      findAddonImpact({ directory, report: join(directory, "package.json") }),
    ).rejects.toMatchObject({ code: "E_IMPACT" });
    await expect(
      findAddonImpact({ directory: join(directory, "src"), operations: ["tags.create"] }),
    ).rejects.toMatchObject({ code: "E_IMPACT" });
  });
});
