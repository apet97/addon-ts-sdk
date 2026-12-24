import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { format } from "prettier";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  AddonSpecError,
  approveAddon,
  buildPreview,
  checkAddonReadiness,
  generateApprovedAddon,
  proposeAddon,
  runWorkflow,
  startAddonRequest,
} from "create-clockify-addon";
import { approveAtTerminal, personEnv } from "./terminal-approval";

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

/**
 * The examples whose proposal waits for the owner's approval, the first one or a new one. Remove the entry when the
 * owner has approved it: the test fails until then.
 */
const awaitingApproval: readonly string[] = [];

async function refusal(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(AddonSpecError);
  return error as AddonSpecError;
}

describe("request-to-add-on workflow", { timeout: 300_000 }, () => {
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
      // Whether the rules reach PostgreSQL shows in the first run.
      await writeFile(
        at("workflow/invariants.ts"),
        invariants
          .replace(', operation: "tags.create"', "")
          .replace("  invariants: [", "  runs: 3,\n  invariants: ["),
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
    // Without an approval it names the command of the person. Without a proposal there is nothing to approve.
    await rm(at("workflow/approval.json"));
    expect(await approval()).toMatchObject({
      status: "warn",
      message: expect.stringMatching(
        /^Nobody has approved workflow\/PROPOSAL\.md\. .* --workflow approve --by "<name>" at a terminal\./,
      ),
    });
    await rm(at("workflow/PROPOSAL.md"));
    expect(await approval()).toBeUndefined();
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
    // An example that nobody has approved yet has a proposal and no approval.
    const recorded = (await readdir(examples)).filter((name) =>
      existsSync(join(examples, name, "workflow/PROPOSAL.md")),
    );
    expect(recorded).toEqual(expect.arrayContaining([...awaitingApproval]));
    for (const example of recorded) {
      const directory = await mkdtemp(join(tmpdir(), "workflow-approved-"));
      onTestFinished(() => rm(directory, { recursive: true, force: true }));
      for (const name of ["workflow", "addon.spec.json", "icon.svg"])
        if (existsSync(join(examples, example, name)))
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

  it("formats the request before a person approves it, so npm run format does not void the approval", async () => {
    const { directory, at } = await started();
    await writeFile(at("addon.spec.json"), JSON.stringify(spec));
    await writeFile(at("workflow/invariants.ts"), invariants);
    await writeFile(at("workflow/request.md"), "# Request\nTag every short entry.\n* once");
    await proposeAddon({ directory });
    await approveAddon({ directory, by: "Reviewer", unattended: true });
    for (const name of ["addon.spec.json", "workflow/request.md", "workflow/invariants.ts"])
      await writeFile(at(name), await format(await readFile(at(name), "utf8"), { filepath: name }));
    await expect(generateApprovedAddon({ directory })).resolves.toMatchObject({ directory });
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
    ]);
    // The Worker can be deployed already, with a key that nobody saw. Another one makes its stored tokens unreadable.
    expect(preview.deploy).toEqual([
      "npx wrangler secret list --config dist/preview/wrangler.toml",
      expect.stringContaining("Never replace the ADDON_KEY of a deployed Worker"),
      // The condition stands in the line itself, for somebody who runs the lines in turn.
      "Only if the list does not name ADDON_KEY: npx wrangler secret put ADDON_KEY --config dist/preview/wrangler.toml",
      'npx wrangler versions upload --config dist/preview/wrangler.toml --preview-alias preview --var "PUBLIC_BASE_URL:https://preview-tag-short-entries.<subdomain>.workers.dev"',
      expect.stringContaining(
        "https://preview-tag-short-entries.<subdomain>.workers.dev/manifest in the developer",
      ),
    ]);
    const wrangler = await readFile(at("dist/preview/wrangler.toml"), "utf8");
    expect(wrangler.indexOf("no_bundle = true")).toBeLessThan(wrangler.indexOf("["));
    expect(wrangler).toContain('main = "worker.js"');

    // The project of a Worker that npm run deploy put into the production app. Its [vars] table is joined rather than
    // repeated, with one value for each name, and its address is not that of the preview.
    const project = await readFile(at("wrangler.toml"), "utf8");
    await writeFile(
      at("wrangler.toml"),
      project.replace("00000000-0000-0000-0000-000000000000", "preview-db") +
        '\n[vars]\nPUBLIC_BASE_URL = "https://tag-short-entries.example.workers.dev"\nCLOCKIFY_PARENT_ORIGIN = "https://app.clockify.me"\nDEVELOPER_MODE = "false"\nOTHER = "kept"\n',
    );
    const ready = await buildPreview({ directory });
    expect(ready.blockers).toEqual([
      "Verification has not passed for the approved files and the current code. Run --workflow verify until it passes.",
      "The approval by Reviewer was recorded unattended (--unattended), so no person confirmed it at a terminal. Have a person run --workflow approve at a terminal before deploying.",
    ]);
    const joined = await readFile(at("dist/preview/wrangler.toml"), "utf8");
    expect(joined.match(/^\[vars\]/gm)).toHaveLength(1);
    expect(joined).toContain(
      '[vars]\nCLOCKIFY_PARENT_ORIGIN = "https://developer.clockify.me"\nDEVELOPER_MODE = "true"\nOTHER = "kept"\n',
    );
    expect(joined.match(/^(?:CLOCKIFY_PARENT_ORIGIN|DEVELOPER_MODE|PUBLIC_BASE_URL)\b/gm)).toEqual([
      "CLOCKIFY_PARENT_ORIGIN",
      "DEVELOPER_MODE",
    ]);
    expect(ready.deploy.slice(-2)).toEqual([
      'npx wrangler versions upload --config dist/preview/wrangler.toml --preview-alias preview --var "PUBLIC_BASE_URL:https://preview-tag-short-entries.example.workers.dev"',
      "Then add https://preview-tag-short-entries.example.workers.dev/manifest in the developer workspace's Developer Portal.",
    ]);
  });
});
