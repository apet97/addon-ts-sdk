import { spawn, spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  approveAddon,
  createFromShape,
  proposeAddon,
  startAddonRequest,
  type ShapeName,
} from "create-clockify-addon";
import { shapeFor, shapes } from "../../create-clockify-addon/src/shapes.mjs";
import { decisionRequests } from "./fixtures/decision-requests.js";
import { shapeRequests } from "./fixtures/shape-requests.js";

const repository = resolve(import.meta.dirname, "../..");
const names = shapes.map(({ name }) => name) as ShapeName[];

async function empty() {
  const directory = await mkdtemp(join(tmpdir(), "shape-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await symlink(join(repository, "node_modules"), join(directory, "node_modules"));
  return directory;
}

function npm(directory: string, ...args: string[]) {
  return new Promise<{ code: number | null; output: string }>((done) => {
    // The variables of this test run make a nested node --test report to its parent.
    const { NODE_TEST_CONTEXT: _context, NODE_OPTIONS: _options, ...env } = process.env;
    const child = spawn("npm", args, { cwd: directory, env });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("close", (code) => done({ code, output }));
  });
}

describe("a new add-on from a shape", { timeout: 180_000 }, () => {
  // npm run verify runs the invariants and tests/planted.test.ts, where each planted bug must break one.
  it.concurrent.each(names)("%s passes verify and ready as it is", async (shape) => {
    const directory = await mkdtemp(join(tmpdir(), "shape-"));
    try {
      await symlink(join(repository, "node_modules"), join(directory, "node_modules"));
      const { open } = await createFromShape({ directory, shape, key: "new-add-on" });
      const spec = JSON.parse(await readFile(join(directory, "addon.spec.json"), "utf8"));
      expect(spec.key).toBe("new-add-on");
      // No question has a silent answer.
      expect([...open].sort()).toEqual(
        [
          ...Object.keys(spec.decisions),
          ...Object.keys(spec.questions).map((id) => `questions.${id}`),
        ].sort(),
      );
      const verify = await npm(directory, "run", "verify");
      expect(verify.code, verify.output).toBe(0);
      expect(verify.output).toMatch(/the invariants find an add-on that/);
      const ready = await npm(directory, "run", "ready");
      expect(ready.code, ready.output).toBe(0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("proposes with its open questions and refuses the approval until they are decided", async () => {
    const directory = await empty();
    await createFromShape({
      directory,
      shape: "team-report",
      request: "Show the hours of the team.",
    });
    const { decisions } = await proposeAddon({ directory });
    expect(decisions.filter(({ open }) => open).map(({ id }) => id)).toContain(
      "questions.overnight",
    );
    const proposal = await readFile(join(directory, "workflow/PROPOSAL.md"), "utf8");
    expect(proposal).toContain("To which day belongs an entry that ends after midnight?");
    expect(proposal).toContain("- `start` (the code now): The whole entry counts");
    expect(proposal).toContain("- `split`: The part before midnight");
    const approve = () => approveAddon({ directory, by: "Reviewer", unattended: true });
    await expect(approve()).rejects.toMatchObject({ code: "E_WORKFLOW_UNDECIDED" });
    const file = join(directory, "addon.spec.json");
    const spec = JSON.parse(await readFile(file, "utf8"));
    for (const entry of [...Object.values(spec.decisions), ...Object.values(spec.questions)])
      (entry as { by: string }).by = "answered";
    await writeFile(file, JSON.stringify(spec));
    await proposeAddon({ directory });
    await expect(approve()).resolves.toMatchObject({ mode: "unattended" });
    spec.questions.overnight.choice = "later";
    await writeFile(file, JSON.stringify(spec));
    await expect(proposeAddon({ directory })).rejects.toMatchObject({
      item: "$.questions.overnight.choice",
    });
  });

  it("refuses an unknown shape, a used directory and the options of the plain project", async () => {
    const directory = await empty();
    await expect(
      createFromShape({ directory, shape: "calendar" as ShapeName }),
    ).rejects.toMatchObject({ code: "E_SHAPE" });
    await writeFile(join(directory, "notes.txt"), "Mine");
    await expect(createFromShape({ directory, shape: "import" })).rejects.toMatchObject({
      code: "E_SPEC_TARGET",
    });
    for (const option of [
      ["--runtime", "worker"],
      ["--template", "x"],
    ]) {
      const { status, stderr } = spawnSync(
        process.execPath,
        [
          join(repository, "create-clockify-addon/bin/create-clockify-addon.mjs"),
          join(directory, "new"),
          "--shape",
          "import",
          ...option,
        ],
        { encoding: "utf8" },
      );
      expect(status).toBe(1);
      expect(stderr).toMatch(option[0] === "--template" ? /Unknown option/ : /Use --shape with/);
    }
  });
});

describe("the offer of a shape", { timeout: 60_000 }, () => {
  const wanted: Record<string, string> = {
    "t10-hours-by-project": "team-report",
    "t13-csv-export": "scheduled-export",
    "t16-utilization": "team-report",
    "t18-client-hours": "team-report",
    "t24-fill-descriptions": "bulk-fix",
    "t28-billable-sweep": "bulk-fix",
    "t31-payroll-week": "team-report",
    "t32-under-hours": "team-report",
  };
  const tasks = join(repository, "benchmark/tasks");
  it.each(readdirSync(tasks))("%s", (task) => {
    const request = readFileSync(join(tasks, task, "request.md"), "utf8");
    expect(shapeFor(request)?.name).toBe(wanted[task]);
  });
  it.each(shapeRequests.map(([request, shape]) => [request.slice(0, 50), shape, request] as const))(
    "%s: %s",
    (_start, shape, request) => expect(shapeFor(request)?.name).toBe(shape),
  );
  it("makes no wrong offer on requests that did not shape the rules", () => {
    const offers = decisionRequests.flatMap(({ request }) => {
      const shape = request && shapeFor(request);
      return shape ? [[shape.name, request.split(/[ .]/).slice(0, 4).join(" ")]] : [];
    });
    expect(offers).toEqual([
      ["threshold-alert", "Set targets of hours"],
      ["threshold-alert", "When a project reaches"],
      ["import", "Import expenses, time off"],
    ]);
  });

  it("stands in the start and the proposal, until the spec or the code says otherwise", async () => {
    const directory = await empty();
    const request = "Fill all blank descriptions at once.";
    const started = await startAddonRequest({ directory, request });
    expect(started.shape?.name).toBe("bulk-fix");
    const file = join(directory, "addon.spec.json");
    const spec = JSON.parse(await readFile(file, "utf8"));
    await writeFile(
      join(directory, "workflow/invariants.ts"),
      `import { defineInvariants } from "@apet97/clockify-addon-sdk/testing";
export const invariants = defineInvariants({
  invariants: [{ name: "a rule", check: () => undefined }],
  steps: [{ name: "a step", run: () => undefined }],
});
`,
    );
    const offered = async (uses: string[]) => {
      await writeFile(
        file,
        JSON.stringify({ ...spec, components: { page: { type: "sidebar", uses } } }),
      );
      return (await proposeAddon({ directory })).shape?.name;
    };
    expect(await offered(["timeEntries.update"])).toBe("bulk-fix");
    // A spec that writes nothing is no bulk fix, whatever the request says.
    expect(await offered(["timeEntries.listForUser"])).toBeUndefined();
  });
});
