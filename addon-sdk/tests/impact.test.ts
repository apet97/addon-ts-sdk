import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { findAddonImpact } from "create-clockify-addon";

const repository = resolve(import.meta.dirname, "../..");
const examples = join(repository, "examples");
const creatorBin = join(repository, "create-clockify-addon/bin/create-clockify-addon.mjs");
/** Two steps of a real report: `run.mjs --twin` of clockify-ts-sdk's drift check with one planted claim. */
const driftReport = join(import.meta.dirname, "fixtures/drift-report.json");

const impact = (...args: string[]) =>
  spawnSync(process.execPath, [creatorBin, ...args], { encoding: "utf8" });

/** The source line that a use names. */
async function lineOf(directory: string, at: string) {
  const [file, line] = at.split(":");
  return (await readFile(join(directory, file!), "utf8")).split("\n")[Number(line) - 1];
}

/** A copy of an example beside it, so that its packages resolve. */
async function copy(example: string) {
  const directory = join(examples, `.impact-${crypto.randomUUID()}`);
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await cp(join(examples, example), directory, {
    recursive: true,
    filter: (source) => !source.includes("node_modules"),
  });
  return directory;
}

describe("which add-ons and handlers use an operation", { timeout: 180_000 }, () => {
  it("names the examples that use the drifted operation of a drift report", async () => {
    // Every example passes the strict scope check, so its spec lists each operation it calls.
    const expected: string[] = [];
    for (const name of await readdir(examples)) {
      if (name.startsWith(".")) continue;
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
    expect(source).toContain("ctx.clockify.timeEntries.get");
    await writeFile(
      handler,
      source.replace(
        "ctx.clockify.timeEntries.get",
        "(ctx.clockify as any).timeEntries[String('get')]",
      ),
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
