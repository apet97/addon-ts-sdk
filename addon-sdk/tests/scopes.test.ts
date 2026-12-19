import { spawnSync } from "node:child_process";
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { checkAddonScopes } from "../../create-clockify-addon/src/index.mjs";

interface Finding {
  readonly code: string;
  readonly item: string;
  readonly message: string;
}

async function check(directory: string): Promise<Report> {
  const report: unknown = await checkAddonScopes({ directory });
  if (!report) throw new Error("The scope check did not run.");
  return report as Report;
}

interface Report {
  readonly ok: boolean;
  readonly scopes: { readonly declared: string[]; readonly required: string[] };
  readonly slots: Readonly<Record<string, { readonly calls: string[] } | undefined>>;
  readonly findings: readonly Finding[];
}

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
    expect(report.slots["jobs.reconcile"]?.calls).toEqual([
      "timeEntries.listForUser",
      "users.list",
    ]);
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
