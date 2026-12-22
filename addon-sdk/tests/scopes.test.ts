import { spawnSync } from "node:child_process";
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { checkAddonScopes } from "create-clockify-addon";

const check = (directory: string) => checkAddonScopes({ directory });

const examples = resolve(import.meta.dirname, "../../examples");
const ledger = join(examples, "time-ledger");
const importer = join(examples, "migration-kit");
const creator = resolve(
  import.meta.dirname,
  "../../create-clockify-addon/bin/create-clockify-addon.mjs",
);
const timeoutMs = 60_000;

/** A copy of an example beside it, so its packages resolve, with one change applied. */
async function variant(example: string, change: (at: (name: string) => string) => Promise<void>) {
  const directory = join(examples, `.scopes-${crypto.randomUUID()}`);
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
      declared: ["TIME_ENTRY_READ", "USER_READ", "WORKSPACE_READ"],
      required: ["TIME_ENTRY_READ", "USER_READ", "WORKSPACE_READ"],
    });
    // The SDK calls what the projection needs; only the installation handler of the add-on calls Clockify.
    expect(report.slots["lifecycle.installed"].calls).toEqual(["workspaces.get"]);
    const imported = await check(importer);
    expect(imported.findings).toEqual([]);
    // The page's start action calls the client only through src/lib/clockify.ts.
    expect(imported.slots["components.migrate.actions.start"].calls).toEqual([
      "projects.list",
      "users.list",
    ]);
    const aliased = await variant(ledger, (at) =>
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
    const directory = await variant(importer, (at) =>
      edit(
        at("src/lib/clockify.ts"),
        "readUsers(clockify: UserClient): Promise<DestUser[]> {\n",
        "readUsers(clockify: UserClient): Promise<DestUser[]> {\n  await (clockify as any).tags.list({});\n",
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
    expect(report.findings[0]?.message).toBe(
      "actions.read calls tags.list at src/lib/clockify.ts:135, but its uses in addon.spec.json do not list it.",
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
