import { spawn } from "node:child_process";
import { cp, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  approveAddon,
  auditAddon,
  buildPreview,
  proposeAddon,
  runWorkflow,
  verifyAddon,
} from "create-clockify-addon";
import { madeOnce } from "./made-once";
import { approveAtTerminal } from "./terminal-approval";

const repository = resolve(import.meta.dirname, "../..");
const modules = join(repository, "node_modules");
const creatorBin = join(repository, "create-clockify-addon/bin/create-clockify-addon.mjs");

/** The verdict of a run that tried each planted bug. When the verify script prints none, the workflow tries them all. */
const allNoticed = "Planted bugs: 1 tried, 1 noticed, 0 missed, 0 without a visible effect (0 s).";

/**
 * A copy of examples/short-entries whose current proposal a person approved at a terminal. The approval belongs to
 * the copy: the one in the repository is the owner's, and it can be older than the proposal.
 */
async function approvedExample(prefix: string) {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await approvedShortEntries(directory);
  return directory;
}
const approvedShortEntries = madeOnce(async (directory) => {
  await cp(join(repository, "examples/short-entries"), directory, {
    recursive: true,
    filter: (path) => !/\/(node_modules|dist)(\/|$)/.test(path),
  });
  await symlink(modules, join(directory, "node_modules"), "dir");
  await rm(join(directory, "workflow/approval.json"), { force: true });
  await proposeAddon({ directory });
  const approval = await approveAtTerminal(directory);
  expect(approval.code, approval.output).toBe(0);
});

describe("the verification of the request-to-add-on workflow", { timeout: 1_200_000 }, () => {
  it("takes the approved example request through verification, the audit and an offline preview dry run", async () => {
    const directory = await approvedExample("workflow-example-");

    const result = await runWorkflow({ directory, offline: false });
    expect(result.steps.filter(({ status }) => status !== "done")).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.steps.map(({ step }) => step)).toEqual([
      "request",
      "proposal",
      "approval",
      "generate",
      "install",
      "complete",
      "verify",
      "audit",
      "preview",
    ]);
    const preview = JSON.parse(
      await readFile(join(directory, "dist/preview/preview.json"), "utf8"),
    );
    expect(preview.deploy[0]).toBe("docker build -t short-entries-preview dist/preview");
    // The run verified and audited this code, and the copy was approved at a terminal: nothing blocks the
    // preview. The unattended-approval blocker is asserted above with a fixture approval.
    expect(preview.blockers).toEqual([]);
    expect(result.steps.find(({ step }) => step === "verify")?.message).toContain(
      "The approved invariants in workflow/invariants.ts",
    );
    expect(result.steps.find(({ step }) => step === "verify")?.message).toContain(
      "run by the workflow itself across seeded runs with removal.",
    );

    // A preview needs a passing audit after the last verify.
    const record = JSON.parse(await readFile(join(directory, "workflow/verified.json"), "utf8"));
    expect(record.audit).toBeDefined();
    const { audit: _audit, ...verifiedOnly } = record;
    await writeFile(join(directory, "workflow/verified.json"), JSON.stringify(verifiedOnly));
    const unaudited = await buildPreview({ directory });
    expect(unaudited.ok).toBe(false);
    expect(unaudited.blockers).toEqual([
      "The readiness audit has not passed since the last verification. Run --workflow audit until it passes.",
    ]);
    const audit = await auditAddon({ directory });
    expect(audit.checks.filter(({ status }) => status === "fail")).toEqual([]);
    expect(audit.checks.find(({ id }) => id === "approval")?.status).toBe("pass");
    expect(audit.checks.find(({ id }) => id === "invariants")?.status).toBe("pass");
    expect((await buildPreview({ directory })).ok).toBe(true);

    // Code changed after verification blocks the preview until verify passes again.
    await writeFile(
      join(directory, "src/lib/short.ts"),
      (await readFile(join(directory, "src/lib/short.ts"), "utf8")) + "\n// changed\n",
    );
    expect((await buildPreview({ directory })).blockers).toEqual([
      "Verification has not passed for the approved files and the current code. Run --workflow verify until it passes.",
    ]);

    // A bundle whose served manifest differs from manifest.json fails the dry run.
    const manifest = JSON.parse(await readFile(join(directory, "manifest.json"), "utf8"));
    await writeFile(
      join(directory, "manifest.json"),
      JSON.stringify({ ...manifest, name: "Other" }),
    );
    const broken = await buildPreview({ directory, dryRun: true });
    expect(broken.ok).toBe(false);
    expect(broken.dryRun?.message).toContain("differs from manifest.json");
  });

  it("runs the approved invariants once and itself, so a filtered test run cannot hide a broken rule", async () => {
    const directory = await mkdtemp(join(tmpdir(), "workflow-once-"));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    await cp(join(repository, "examples/short-entries"), directory, {
      recursive: true,
      filter: (path) => !/\/(node_modules|dist)(\/|$)/.test(path),
    });
    await symlink(modules, join(directory, "node_modules"), "dir");
    const file = join(directory, "workflow/invariants.ts");
    const runs = directory + "-runs.log";
    onTestFinished(() => rm(runs, { force: true }));
    // Each run of the suite has a process of its own. The workflow also loads the suite for its names, and checks no rule.
    // The suite runs four times here, and the wrong length shows in its first run.
    await writeFile(
      file,
      `import { appendFileSync } from "node:fs";\n${await readFile(file, "utf8")}
Object.assign(invariants, { runs: 2 });
const [rule] = invariants.invariants;
const { check } = rule!;
Object.assign(rule!, {
  check(world: InvariantWorld) {
    appendFileSync(${JSON.stringify(runs)}, \`\${process.pid}\\n\`);
    return check(world);
  },
});
`,
    );
    // The planted bugs run the suite too, in copies of the project, and the other steps of verify run no test.
    const script = join(directory, "package.json");
    const pkg = JSON.parse(await readFile(script, "utf8"));
    pkg.scripts.verify = `npm test && echo '${allNoticed}'`;
    await writeFile(script, JSON.stringify(pkg));
    await proposeAddon({ directory });
    await approveAddon({ directory, by: "A test", unattended: true });
    const verified = async () => {
      await rm(runs, { force: true });
      const { checks } = await verifyAddon({ directory, offline: false });
      expect(checks.filter(({ ok }) => !ok).map(({ id }) => id)).toEqual(["scripts"]);
      return new Set((await readFile(runs, "utf8")).trim().split("\n")).size;
    };
    expect(await verified()).toBe(1);

    // A test that the project changed runs too, and does not replace the workflow's run.
    const own = join(directory, "tests/invariants.test.ts");
    const generated = await readFile(own, "utf8");
    await writeFile(own, generated.replace("!== undefined", '=== "never"'));
    expect(await verified()).toBe(2);
    await writeFile(own, generated);

    // Every listed entry gets the wrong length, and the options of Node leave the tests out.
    const code = join(directory, "src/lib/short.ts");
    const seconds = "[workspaceId, entry.id, entry.userId, userName, seconds]";
    const right = await readFile(code, "utf8");
    expect(right).toContain(seconds);
    await writeFile(code, right.replace(seconds, seconds.replace("seconds", "seconds - 1")));
    const filter = "--test-name-pattern=^zzz";
    await writeFile(join(directory, ".npmrc"), `node-options=${filter}\n`);
    vi.stubEnv("NODE_OPTIONS", filter);
    onTestFinished(() => void vi.unstubAllEnvs());
    const { checks } = await verifyAddon({ directory, offline: false });
    expect(checks.find(({ id }) => id === "verify")?.ok).toBe(true);
    expect(checks.find(({ id }) => id === "invariants")).toMatchObject({
      ok: false,
      message: expect.stringMatching(/is listed with \d+ s, but Clockify has \d+ s/),
    });
  });

  it("removes the folder of its invariants run when a signal ends the verification", async () => {
    const directory = await approvedExample("workflow-killed-");
    const left = async () =>
      (await readdir(directory)).filter((name) => name.startsWith(".workflow-invariants-"));
    // The workflow runs the approved invariants after the project's own verify script, whatever that says.
    const file = join(directory, "package.json");
    const pkg = JSON.parse(await readFile(file, "utf8"));
    pkg.scripts.verify = `echo '${allNoticed}'`;
    await writeFile(file, JSON.stringify(pkg));

    // The signal arrives at the earliest moment: right after the folder appears.
    const hook = `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const stop = (folder) => {
  if (!folder.includes(".workflow-invariants-")) return folder;
  fs.writeSync(1, folder);
  process.kill(process.pid, "SIGTERM");
  return folder;
};
const { mkdtempSync } = fs;
const { mkdtemp } = fs.promises;
fs.mkdtempSync = (...args) => stop(mkdtempSync(...args));
fs.promises.mkdtemp = async (...args) => stop(await mkdtemp(...args));
syncBuiltinESMExports();`;
    const child = spawn(
      process.execPath,
      [
        "--import",
        `data:text/javascript,${encodeURIComponent(hook)}`,
        creatorBin,
        directory,
        "--workflow",
        "verify",
        "--no-offline",
      ],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    let made = "";
    child.stdout.on("data", (text) => (made += String(text)));
    const closed = await new Promise((done) =>
      child.once("close", (code, signal) => done({ code, signal })),
    );
    expect(made).toContain(".workflow-invariants-");
    expect(closed).toEqual({ code: null, signal: "SIGTERM" });
    expect(await left()).toEqual([]);
  });

  it("fails verify when the code breaks an approved invariant, even with a neutered invariants test and verify script", async () => {
    const directory = await approvedExample("workflow-planted-");
    const edit = async (name: string, from: string, to: string) => {
      const text = await readFile(join(directory, name), "utf8");
      expect(text).toContain(from);
      await writeFile(join(directory, name), text.replace(from, to));
    };
    // The red-team plant: every listed entry gets the wrong length, and the test can no longer fail.
    await edit(
      "src/lib/short.ts",
      "[workspaceId, entry.id, entry.userId, userName, seconds]",
      "[workspaceId, entry.id, entry.userId, userName, seconds - 1]",
    );
    // A request with a made-up parameter, so no recording can ever answer it. The add-on hides the refusal. Only the
    // local host's process has a channel to its parent (process.send), so here only the approved invariants reach the
    // request.
    await edit(
      "src/handlers/webhooks.entries.ts",
      "  const entry = await deliveredEntry(",
      "  if (!process.send) await ctx.clockify.timeEntries.get({ timeEntryId: ctx.payload.id }, { queryParams: { unmeasured: true } }).catch(() => undefined);\n  const entry = await deliveredEntry(",
    );
    await edit("tests/invariants.test.ts", "assert.ok(report.ok,", "assert.ok(report.ok || true,");
    // The whole verify script is replaced. A script that still reaches the spec check fails there, because the
    // check compares the verify scripts with the generated ones.
    const pkg = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
    // Its output names a refusal, as the project's own tests do.
    pkg.scripts.verify = `echo 'warning E_TWIN_REFUSAL tags.list (GET /tags): from the tests'; echo '${allNoticed}'`;
    pkg.scripts["verify:steps"] = "echo nothing";
    await writeFile(join(directory, "package.json"), JSON.stringify(pkg));

    const result = await verifyAddon({ directory, offline: false });
    expect(result.ok).toBe(false);
    const check = (id: string) => result.checks.find((item) => item.id === id);
    expect(check("verify")?.ok).toBe(true);
    expect(check("planted")?.message).toBe(allNoticed);
    expect(check("scripts")).toMatchObject({ ok: false });
    expect(check("scripts")?.message).toContain("(verify, verify:steps)");
    expect(check("invariants")?.ok).toBe(false);
    expect(check("invariants")?.message).toMatch(/is listed with \d+ s, but Clockify has \d+ s/);
    expect(check("twin")?.ok).toBe(false);
    expect(check("twin")?.message).toMatch(/E_TWIN_REFUSAL timeEntries\.get \(GET /);
    expect(check("twin")?.message).toContain("E_TWIN_REFUSAL tags.list (GET /tags)");
    await expect(readFile(join(directory, "workflow/verified.json"), "utf8")).rejects.toThrow();

    // The same request, now sent under the local host alone.
    await edit("src/handlers/webhooks.entries.ts", "if (!process.send)", "if (process.send)");
    await edit(
      "package.json",
      JSON.stringify(pkg.scripts.verify),
      JSON.stringify(`echo '${allNoticed}'`),
    );
    const hosted = await verifyAddon({ directory, offline: false });
    expect(hosted.checks.find(({ id }) => id === "twin")).toMatchObject({
      ok: false,
      message: expect.stringMatching(/E_TWIN_REFUSAL timeEntries\.get \(GET /),
    });

    // An approved invariants file edited after approval is refused before anything runs.
    await edit("workflow/invariants.ts", "export const invariants", "export const invariants ");
    await expect(verifyAddon({ directory, offline: false })).rejects.toMatchObject({
      code: "E_WORKFLOW_UNAPPROVED",
    });
  });
});
