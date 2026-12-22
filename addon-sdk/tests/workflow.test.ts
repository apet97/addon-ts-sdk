import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { format } from "prettier";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  AddonSpecError,
  approveAddon,
  buildPreview,
  checkAddonReadiness,
  generateApprovedAddon,
  proposeAddon,
  runWorkflow,
  auditAddon,
  startAddonRequest,
  verifyAddon,
} from "create-clockify-addon";
import { madeOnce } from "./made-once";

const repository = resolve(import.meta.dirname, "../..");
const modules = join(repository, "node_modules");
const creatorBin = join(repository, "create-clockify-addon/bin/create-clockify-addon.mjs");

const spec = {
  specVersion: 2,
  key: "tag-short-entries",
  name: "Tag short entries",
  description: "Tags short time entries.",
  runtime: "node",
  store: "sqlite",
  components: { panel: { type: "sidebar", uses: ["workspaces.get"] } },
  webhooks: {
    entries: {
      events: ["NEW_TIME_ENTRY", "TIMER_STOPPED", "TIME_ENTRY_UPDATED"],
      uses: ["timeEntries.get", "tags.create"],
    },
  },
  // The time entry event raises this question, and an approval needs an answer to it.
  decisions: {
    "period.runningTimers": {
      choice: "skipped",
      by: "defaulted",
      reason: "A running timer has no length yet.",
    },
  },
};

const invariants = `import { defineInvariants } from "@apet97/clockify-addon-sdk/testing";
export const invariants = defineInvariants({
  invariants: [{ name: "a short entry is tagged once", description: "No entry gets two tags.", check: (world) => world.compared(1, "an entry") }],
  steps: [{ name: "a user saves an entry", run: () => undefined }],
  faults: [{ kind: "clockify-429", operation: "tags.create" }],
});
`;

async function started() {
  const directory = await mkdtemp(join(tmpdir(), "workflow-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await startAddonRequest({
    directory,
    request: "Tag every time entry shorter than five minutes so admins can find it.",
  });
  return { directory, at: (name: string) => join(directory, name) };
}

/** The environment without the variables that mark an agent or CI run. */
const personEnv = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => !/^(CLAUDE|CODEX|OPENCODE|AI_AGENT$|CI$)/.test(name),
  ),
);

/** Run --workflow approve in a pseudo-terminal through script(1), typing the code it shows (or a wrong one). */
function approveAtTerminal(directory: string, answer?: string) {
  const argv = [process.execPath, creatorBin, directory, "--workflow", "approve", "--by", "Alice"];
  const quoted = argv.map((part) => `'${part}'`).join(" ");
  // script(1) needs a pipe, not a socket, on stdin, so cat sits in front of it.
  const script =
    process.platform === "darwin"
      ? `script -q /dev/null ${quoted}`
      : `script -q -e -c "${quoted.replaceAll('"', '\\"')}" /dev/null`;
  const child = spawn("sh", ["-c", `cat | ${script}`], { env: personEnv });
  let output = "";
  let answered = false;
  return new Promise<{ code: number | null; output: string }>((done) => {
    child.stdout.on("data", (chunk) => {
      output += chunk;
      const code = /Type ([0-9a-f]{6}) to approve/.exec(output)?.[1];
      if (code && !answered) {
        answered = true;
        child.stdin.end(`${answer ?? code}\r`);
      }
    });
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("close", (code) => done({ code, output }));
  });
}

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

/**
 * The examples whose new proposal waits for the owner's approval. Remove the entry when the owner has approved it:
 * the test fails until then.
 */
const awaitingApproval: readonly string[] = ["long-entry-flag", "short-entries"];

async function refusal(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(AddonSpecError);
  return error as AddonSpecError;
}

describe("request-to-add-on workflow", { timeout: 120_000 }, () => {
  it("refuses a proposal without a named invariant, then writes the spec, effects and invariants for review", async () => {
    const { directory, at } = await started();
    expect((await refusal(proposeAddon({ directory }))).reason).toContain(
      "at least one business invariant",
    );

    await writeFile(at("addon.spec.json"), JSON.stringify(spec));
    await writeFile(at("workflow/invariants.ts"), invariants);
    const result = await proposeAddon({ directory });
    const proposal = await readFile(at("workflow/PROPOSAL.md"), "utf8");

    expect(result.invariants).toEqual(["a short entry is tagged once"]);
    expect(result.effects.map(({ operation, write }) => [operation, write])).toEqual([
      ["tags.create", true],
      ["timeEntries.get", false],
      ["workspaces.get", false],
    ]);
    expect(proposal).toContain("Tag every time entry shorter than five minutes");
    expect(proposal).toContain("`POST /workspaces/{workspaceId}/tags`");
    expect(proposal).toContain("TAG_WRITE");
    expect(proposal).toContain("calls: 3 (2 read, 1 write)");
    // Measured on 2026-12-20: a repeated tag create is refused ("already exists"), so the plan
    // marks it safe and raises no idempotency risk for it.
    expect(proposal).toMatch(/\| `tags.create` .*\| safe \(observed\) \|/);
    expect(proposal).not.toMatch(/`tags.create` writes to Clockify .* must make it idempotent/);
    expect(proposal).toContain("- a short entry is tagged once: No entry gets two tags.");
    expect(proposal).toContain("Faults: clockify-429 on tags.create.");
    expect(proposal).toContain("- Stored tables: none.\n");
  });

  it("starts with a valid manifest key when the directory name is too short for one", async () => {
    const parent = await mkdtemp(join(tmpdir(), "workflow-key-"));
    onTestFinished(() => rm(parent, { recursive: true, force: true }));
    await startAddonRequest({ directory: join(parent, "1"), request: "Flag long entries." });
    const starter = JSON.parse(await readFile(join(parent, "1/addon.spec.json"), "utf8"));
    expect(starter.key).toBe("clockify-addon");
  });

  it("lists a page's own views and actions as routes, not as pages", async () => {
    const { directory, at } = await started();
    await writeFile(
      at("addon.spec.json"),
      JSON.stringify({
        ...spec,
        components: {
          panel: {
            type: "sidebar",
            accessLevel: "ADMINS",
            uses: ["workspaces.get"],
            views: { csv: { accessLevel: "ADMINS", uses: ["timeEntries.get"] } },
            actions: { sync: { calledBy: "The payroll program at night." } },
          },
        },
        actions: { vote: { calledBy: "A bot.", forOthers: "A vote on any entry is public." } },
      }),
    );
    await writeFile(at("workflow/invariants.ts"), invariants);
    await proposeAddon({ directory });
    const proposal = await readFile(at("workflow/PROPOSAL.md"), "utf8");
    expect(proposal).toContain('- Page `components.panel`: sidebar "Tag short entries", ADMINS');
    expect(proposal).toContain(
      "- Route `components.panel.views.csv`, GET `/views/csv`, ADMINS, calls `timeEntries.get`.",
    );
    expect(proposal).not.toContain("Page `components.panel.views.csv`");
    expect(proposal).toContain(
      "- No page calls `components.panel.actions.sync`. Its caller: The payroll program at night.",
    );
    expect(proposal).toContain(
      "- With `actions.vote` every member can change what belongs to another person, and Clockify does not check it: A vote on any entry is public.",
    );
  });

  it("lists a projection with its copy, handler, table and the operations that the SDK calls for it", async () => {
    const { directory, at } = await started();
    await writeFile(
      at("addon.spec.json"),
      JSON.stringify({
        ...spec,
        store: "sqlite",
        webhooks: undefined,
        projections: {
          entries: {
            source: "timeEntries",
            fields: ["projectId"],
            running: false,
            since: { days: 62 },
            changed: { uses: ["tags.create"] },
          },
        },
      }),
    );
    await writeFile(at("workflow/invariants.ts"), invariants);
    const { effects } = await proposeAddon({ directory });
    expect(effects.map(({ operation }) => operation)).toEqual([
      "tags.create",
      "timeEntries.get",
      "timeEntries.listForUser",
      "users.list",
      "workspaces.get",
    ]);
    const proposal = await readFile(at("workflow/PROPOSAL.md"), "utf8");
    expect(proposal).toContain(
      "- Projection `projections.entries`: a copy of the time entries of the last 62 days, finished entries only, with `projectId`.",
    );
    expect(proposal).toContain("- Handler `projections.entries.changed`, calls `tags.create`.");
    expect(proposal).toContain("- Stored tables: `entries`. Uninstall deletes");
    expect(proposal).toContain("Built in: `entries` equals Clockify's time entries");
  });

  it.skipIf(!process.env.CLOCKIFY_TEST_POSTGRES_URL)(
    "names the unwritten projection handlers, and runs the invariants of a PostgreSQL add-on on PostgreSQL",
    async () => {
      const { directory, at } = await started();
      await writeFile(
        at("addon.spec.json"),
        JSON.stringify({
          ...spec,
          store: "postgres",
          components: undefined,
          webhooks: undefined,
          projections: {
            entries: { source: "timeEntries", running: true, changed: {}, reconciled: {} },
          },
          // The copy raises these questions too, and an approval needs an answer to each.
          decisions: {
            "period.timeZone": { choice: "instants", by: "answered" },
            "period.runningTimers": { choice: "counted", by: "answered" },
            "period.entryTypes": { choice: "all", by: "answered" },
            "records.deletedEntries": { choice: "follow", by: "answered" },
          },
        }),
      );
      await writeFile(
        at("workflow/invariants.ts"),
        invariants.replace(', operation: "tags.create"', ""),
      );
      await proposeAddon({ directory });
      await approveAddon({ directory, by: "Reviewer", unattended: true });
      const generated = await generateApprovedAddon({ directory });
      expect(generated.stubs).toEqual([
        "src/handlers/projections.entries.changed.ts",
        "src/handlers/projections.entries.reconciled.ts",
      ]);
      await symlink(modules, at("node_modules"), "dir");
      const { status, stdout } = spawnSync(
        process.execPath,
        ["--import", "tsx", "--test", "tests/invariants.test.ts"],
        { cwd: directory, encoding: "utf8" },
      );
      expect(status, stdout).toBe(0);
    },
  );

  it("generates only from an approval that covers the current request, spec, invariants and proposal", async () => {
    const { directory, at } = await started();
    await writeFile(at("addon.spec.json"), JSON.stringify(spec));
    await writeFile(at("workflow/invariants.ts"), invariants);
    await proposeAddon({ directory });

    expect((await refusal(generateApprovedAddon({ directory }))).code).toBe(
      "E_WORKFLOW_UNAPPROVED",
    );
    expect((await refusal(approveAddon({ directory, by: " " }))).item).toBe("--by");
    await approveAddon({ directory, by: "Reviewer", unattended: true });

    await writeFile(
      at("addon.spec.json"),
      JSON.stringify({ ...spec, description: "Changed after review." }),
    );
    expect((await refusal(generateApprovedAddon({ directory }))).reason).toContain(
      "addon.spec.json",
    );
    const stale = await runWorkflow({ directory });
    expect(stale).toMatchObject({ ok: false, stoppedAt: "approval" });
    expect(await readFile(at("workflow/PROPOSAL.md"), "utf8")).toContain("Changed after review.");

    await approveAddon({ directory, by: "Reviewer", unattended: true });
    const generated = await generateApprovedAddon({ directory });
    expect(generated.stubs).toEqual([
      "src/handlers/components.panel.ts",
      "src/handlers/webhooks.entries.ts",
    ]);
    expect(await readFile(at("tests/invariants.test.ts"), "utf8")).toContain(
      'import { invariants } from "../workflow/invariants.js";',
    );
    // The generator's own rewrite of addon.spec.json keeps the approval valid.
    await symlink(modules, at("node_modules"), "dir");
    const run = await runWorkflow({ directory });
    expect(run).toMatchObject({ ok: false, stoppedAt: "complete" });
    expect(run.steps.at(-1)?.message).toContain("src/handlers/webhooks.entries.ts");
    // The lint of the project reads the invariants too.
    const lint = () => spawnSync("npm", ["run", "lint"], { cwd: directory, encoding: "utf8" });
    const check = () =>
      spawnSync(process.execPath, [creatorBin, directory, "--check"], { encoding: "utf8" });
    const approval = async () =>
      (await checkAddonReadiness({ directory, audit: false, planted: false })).checks.find(
        ({ id }) => id === "approval",
      );
    expect(lint()).toMatchObject({ status: 0 });
    expect(check()).toMatchObject({ status: 0, stdout: expect.not.stringContaining("E_APPROVAL") });
    expect(await approval()).toBeUndefined();
    await writeFile(at("workflow/invariants.ts"), invariants + "const unused = 1;\n");
    // The approval no longer covers the file. The check says so, and passes, because only a person can approve.
    const uncovered =
      "E_APPROVAL_STALE The approval in workflow/approval.json is out of date. It does not cover workflow/invariants.ts, which changed since. Run create-clockify-addon --workflow propose.";
    expect(check()).toMatchObject({
      status: 0,
      stdout: expect.stringContaining("pending " + uncovered),
    });
    expect(await approval()).toMatchObject({
      status: "fail",
      message: expect.stringContaining(uncovered),
    });
    const failed = lint();
    expect(failed.status).not.toBe(0);
    expect(failed.stdout).toMatch(/workflow\/invariants\.ts[^]*'unused' is assigned a value/);
  });

  it("names a reformatted stub, and each edited file that the generator now writes differently", async () => {
    const { directory, at } = await started();
    await writeFile(at("addon.spec.json"), JSON.stringify(spec));
    await writeFile(at("workflow/invariants.ts"), invariants);
    await proposeAddon({ directory });
    await approveAddon({ directory, by: "Reviewer", unattended: true });
    await generateApprovedAddon({ directory });
    await symlink(modules, at("node_modules"), "dir");
    const stub = "src/handlers/webhooks.entries.ts";
    const text = await readFile(at(stub), "utf8");
    const styled = await format(text, { filepath: stub, singleQuote: true, useTabs: true });
    expect(styled).not.toBe(text);
    await writeFile(at(stub), styled);
    await writeFile(at("tests/twin.ts"), "export const mine = 1;\n");
    // The record of an older generator, which wrote another tests/twin.ts.
    const pkg = JSON.parse(await readFile(at("package.json"), "utf8"));
    pkg.clockifyAddon.generated.files["tests/twin.ts"] = "0123456789abcdef";
    const older = JSON.stringify(pkg);

    await writeFile(at("package.json"), older);
    const run = await runWorkflow({ directory });
    const generate = run.steps.find(({ step }) => step === "generate");
    expect(generate?.message).toMatch(/Kept tests\/twin\.ts: you changed it/);
    expect(run.steps.at(-1)?.message).toContain(stub);

    await writeFile(at("package.json"), older);
    const cli = spawnSync(process.execPath, [creatorBin, directory, "--workflow", "generate"], {
      encoding: "utf8",
    });
    expect(cli.status, cli.stderr).toBe(0);
    expect(cli.stdout).toMatch(/^kept tests\/twin\.ts: you changed it/m);
    expect(cli.stdout).toContain(stub);
  });

  it("records an approval only after a person types the code shown at a terminal, unless it is marked unattended", async () => {
    const { directory, at } = await started();
    await writeFile(at("addon.spec.json"), JSON.stringify(spec));
    await writeFile(at("workflow/invariants.ts"), invariants);
    const { digest } = await proposeAddon({ directory });
    const approve = (env: NodeJS.ProcessEnv, ...extra: string[]) =>
      spawnSync(
        process.execPath,
        [creatorBin, directory, "--workflow", "approve", "--by", "Alice", ...extra],
        { encoding: "utf8", env },
      );

    // An agent or CI run, and a run with no terminal, record nothing.
    const agent = approve({ ...personEnv, CLAUDECODE: "1" });
    expect(agent.status).toBe(1);
    expect(agent.stderr).toContain("E_WORKFLOW_APPROVAL");
    expect(agent.stderr).toContain("CLAUDECODE is set");
    const piped = approve(personEnv);
    expect(piped.status).toBe(1);
    expect(piped.stderr).toContain("needs a person at an interactive terminal");
    expect((await refusal(approveAddon({ directory, by: "Alice" }))).code).toBe(
      "E_WORKFLOW_APPROVAL",
    );
    await expect(readFile(at("workflow/approval.json"), "utf8")).rejects.toThrow();

    if (spawnSync("sh", ["-c", "command -v script"]).status === 0) {
      const wrong = await approveAtTerminal(directory, "000000");
      expect(wrong.output).toContain(`Proposal digest: ${digest}`);
      // The reviewer sees the questions that the word lists did not raise before they approve.
      expect(wrong.output).toContain("Not asked, because the request has no word for them:");
      expect(wrong.output).toContain(
        "- people.viewers: Who may see the result or get the message?",
      );
      expect(wrong.output).toContain("The confirmation code did not match");
      await expect(readFile(at("workflow/approval.json"), "utf8")).rejects.toThrow();
      const right = await approveAtTerminal(directory);
      expect(right.code, right.output).toBe(0);
      expect(JSON.parse(await readFile(at("workflow/approval.json"), "utf8"))).toMatchObject({
        approvedBy: "Alice",
        mode: "attended",
        digest,
      });
    }

    // The unattended path is explicit, and the record and the run say so.
    const unattended = approve({ ...personEnv, CLAUDECODE: "1" }, "--unattended");
    expect(unattended.status).toBe(0);
    expect(unattended.stdout).toContain("Recorded an UNATTENDED approval");
    expect(JSON.parse(await readFile(at("workflow/approval.json"), "utf8")).mode).toBe(
      "unattended",
    );
    const run = await runWorkflow({ directory });
    expect(run.steps.find(({ step }) => step === "approval")).toMatchObject({
      mode: "unattended",
      message: expect.stringContaining("recorded unattended (--unattended)"),
    });
  });

  it("has a current approval for each example, except for those that wait for the owner", async () => {
    const examples = join(repository, "examples");
    const recorded = (await readdir(examples)).filter((name) =>
      existsSync(join(examples, name, "workflow/approval.json")),
    );
    expect(recorded).toEqual(expect.arrayContaining([...awaitingApproval]));
    for (const example of recorded) {
      const directory = await mkdtemp(join(tmpdir(), "workflow-approved-"));
      onTestFinished(() => rm(directory, { recursive: true, force: true }));
      for (const name of ["workflow", "addon.spec.json"])
        await cp(join(examples, example, name), join(directory, name), { recursive: true });
      const proposal = () => readFile(join(directory, "workflow/PROPOSAL.md"), "utf8");
      const committed = await proposal();
      const run = await runWorkflow({ directory });
      // The owner approves the committed proposal, so it is the one that the files produce.
      expect(await proposal(), example).toBe(committed);
      const approval = run.steps.find(({ step }) => step === "approval");
      if (awaitingApproval.includes(example)) {
        expect(run, example).toMatchObject({ ok: false, stoppedAt: "approval" });
        expect(approval, example).toMatchObject({ status: "stopped" });
        expect((await refusal(generateApprovedAddon({ directory }))).code, example).toBe(
          "E_WORKFLOW_UNAPPROVED",
        );
      } else expect(approval, example).toMatchObject({ status: "done" });
    }
  });

  it("names each step in the CLI and refuses options that do not belong to it", () => {
    const unknown = spawnSync(process.execPath, [creatorBin, "--workflow", "ship"], {
      encoding: "utf8",
    });
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toContain("--workflow must be one of: start, propose, approve");
    const misplaced = spawnSync(
      process.execPath,
      [creatorBin, ".", "--workflow", "approve", "--dry-run"],
      {
        encoding: "utf8",
      },
    );
    expect(misplaced.status).toBe(1);
    expect(misplaced.stderr).toContain(
      "Use --workflow approve with at most one directory and --by, --unattended, --json.",
    );
  });

  it("packages a Worker preview with its wrangler.toml and names the placeholder D1 database as a blocker", async () => {
    const { directory, at } = await started();
    await symlink(modules, at("node_modules"), "dir");
    await writeFile(
      at("addon.spec.json"),
      JSON.stringify({ ...spec, runtime: "worker", store: "d1", webhooks: undefined }),
    );
    await writeFile(
      at("workflow/invariants.ts"),
      invariants.replace(', operation: "tags.create"', ""),
    );
    await proposeAddon({ directory });
    await approveAddon({ directory, by: "Reviewer", unattended: true });
    await generateApprovedAddon({ directory });
    // The default invariants database is SQLite, which a D1 add-on refuses, so the test opens a local D1.
    const invariantsTest = await readFile(at("tests/invariants.test.ts"), "utf8");
    expect(invariantsTest).toContain("createD1Database(localD1(runtime))");
    expect(invariantsTest).toContain("async function database()");

    const preview = await buildPreview({ directory, dryRun: true });
    // The bundle builds, but the handlers were never verified or audited, so the preview fails.
    expect(preview.dryRun?.ok).toBe(true);
    expect(preview.ok).toBe(false);
    expect(preview.bundle.file).toBe("worker.js");
    expect(preview.approvalMode).toBe("unattended");
    expect(preview.blockers).toEqual([
      "Verification has not passed for the approved files and the current code. Run --workflow verify until it passes.",
      "The approval by Reviewer was recorded unattended (--unattended), so no person confirmed it at a terminal. Have a person run --workflow approve at a terminal before deploying.",
      "wrangler.toml has the placeholder of the D1 database ID. Run npx wrangler d1 create tag-short-entries and write the ID that it prints there. This is the database for the preview.",
      'Set PUBLIC_BASE_URL = "https://<preview URL>" under [vars] in wrangler.toml. The preview URL is https://preview-<name>.<workers.dev subdomain>.workers.dev.',
    ]);
    expect(preview.deploy.at(-1)).toBe(
      "npx wrangler versions upload --config dist/preview/wrangler.toml --preview-alias preview",
    );
    const wrangler = await readFile(at("dist/preview/wrangler.toml"), "utf8");
    expect(wrangler.indexOf("no_bundle = true")).toBeLessThan(wrangler.indexOf("["));
    expect(wrangler).toContain('main = "worker.js"');

    // The project's own [vars] table, with the preview URL, is joined rather than repeated.
    const project = await readFile(at("wrangler.toml"), "utf8");
    await writeFile(
      at("wrangler.toml"),
      project.replace("00000000-0000-0000-0000-000000000000", "preview-db") +
        '\n[vars]\nPUBLIC_BASE_URL = "https://preview-tag.example.workers.dev"\n',
    );
    const ready = await buildPreview({ directory });
    expect(ready.blockers).toEqual([
      "Verification has not passed for the approved files and the current code. Run --workflow verify until it passes.",
      "The approval by Reviewer was recorded unattended (--unattended), so no person confirmed it at a terminal. Have a person run --workflow approve at a terminal before deploying.",
    ]);
    const joined = await readFile(at("dist/preview/wrangler.toml"), "utf8");
    expect(joined.match(/^\[vars\]/gm)).toHaveLength(1);
    expect(joined).toContain(
      '[vars]\nCLOCKIFY_PARENT_ORIGIN = "https://developer.clockify.me"\nDEVELOPER_MODE = "true"\nPUBLIC_BASE_URL = "https://preview-tag.example.workers.dev"',
    );
  });

  it(
    "takes the approved example request through verification, the audit and an offline preview dry run",
    { timeout: 300_000 },
    async () => {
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
        "run by the workflow itself across seeded runs with removal and faults",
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
    },
  );

  it(
    "runs the approved invariants once and itself, so a filtered test run cannot hide a broken rule",
    { timeout: 300_000 },
    async () => {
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
      // The test spreads the invariants when it runs, not when the file loads.
      await writeFile(
        file,
        `import { appendFileSync } from "node:fs";\n${await readFile(file, "utf8")}
const { steps } = invariants;
Object.defineProperty(invariants, "steps", {
  enumerable: true,
  get: () => (appendFileSync(${JSON.stringify(runs)}, "run\\n"), steps),
});
`,
      );
      // The planted bugs run the suite too, in copies of the project, and the other steps of verify run no test.
      const script = join(directory, "package.json");
      const pkg = JSON.parse(await readFile(script, "utf8"));
      pkg.scripts.verify =
        "npm test && echo 'Planted bugs: 1 tried, 1 noticed, 0 missed, 0 without a visible effect (0 s).'";
      await writeFile(script, JSON.stringify(pkg));
      await proposeAddon({ directory });
      await approveAddon({ directory, by: "A test", unattended: true });
      const verified = async () => {
        await rm(runs, { force: true });
        const { checks } = await verifyAddon({ directory, offline: false });
        expect(checks.filter(({ ok }) => !ok).map(({ id }) => id)).toEqual(["scripts"]);
        return (await readFile(runs, "utf8")).trim().split("\n").length;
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
    },
  );

  it(
    "removes the folder of its invariants run when a signal ends the verification",
    { timeout: 300_000 },
    async () => {
      const directory = await approvedExample("workflow-killed-");
      const left = async () =>
        (await readdir(directory)).filter((name) => name.startsWith(".workflow-invariants-"));
      // The workflow runs the approved invariants after the project's own verify script, whatever that says.
      const file = join(directory, "package.json");
      const pkg = JSON.parse(await readFile(file, "utf8"));
      pkg.scripts.verify = "true";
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
    },
  );

  it(
    "fails verify when the code breaks an approved invariant, even with a neutered invariants test and verify script",
    { timeout: 300_000 },
    async () => {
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
      // A request without a measured answer, whose refusal the add-on hides. Only the local host's process has a
      // channel to its parent (process.send), so here only the approved invariants reach the request.
      await edit(
        "src/handlers/webhooks.entries.ts",
        "  const entry = await deliveredEntry(",
        "  if (!process.send) await ctx.clockify.timeEntries.get({ timeEntryId: ctx.payload.id, hydrated: true }).catch(() => undefined);\n  const entry = await deliveredEntry(",
      );
      await edit(
        "tests/invariants.test.ts",
        "assert.ok(report.ok,",
        "assert.ok(report.ok || true,",
      );
      // The whole verify script is replaced. A script that still reaches the spec check fails there, because the
      // check compares the verify scripts with the generated ones.
      const pkg = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
      // Its output names a refusal, as the project's own tests do.
      pkg.scripts.verify = "echo 'warning E_TWIN_REFUSAL tags.list (GET /tags): from the tests'";
      await writeFile(join(directory, "package.json"), JSON.stringify(pkg));

      const result = await verifyAddon({ directory, offline: false });
      expect(result.ok).toBe(false);
      const check = (id: string) => result.checks.find((item) => item.id === id);
      expect(check("verify")?.ok).toBe(true);
      expect(check("scripts")).toMatchObject({ ok: false });
      expect(check("scripts")?.message).toContain("(verify)");
      expect(check("invariants")?.ok).toBe(false);
      expect(check("invariants")?.message).toMatch(/is listed with \d+ s, but Clockify has \d+ s/);
      expect(check("twin")?.ok).toBe(false);
      expect(check("twin")?.message).toMatch(/E_TWIN_REFUSAL timeEntries\.get \(GET /);
      expect(check("twin")?.message).toContain("E_TWIN_REFUSAL tags.list (GET /tags)");
      await expect(readFile(join(directory, "workflow/verified.json"), "utf8")).rejects.toThrow();

      // The same request, now sent under the local host alone.
      await edit("src/handlers/webhooks.entries.ts", "if (!process.send)", "if (process.send)");
      await edit("package.json", JSON.stringify(pkg.scripts.verify), JSON.stringify("true"));
      const hosted = await verifyAddon({ directory, offline: false });
      expect(hosted.checks.find(({ id }) => id === "twin")).toMatchObject({
        ok: false,
        message: expect.stringMatching(/E_TWIN_REFUSAL timeEntries\.get \(GET /),
      });

      // An approved invariants file edited after approval is refused before anything runs.
      await edit("workflow/invariants.ts", "export const invariants", "export const invariants ");
      expect((await refusal(verifyAddon({ directory, offline: false }))).code).toBe(
        "E_WORKFLOW_UNAPPROVED",
      );
    },
  );
});
