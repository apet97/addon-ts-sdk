import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  AddonSpecError,
  approveAddon,
  buildPreview,
  generateApprovedAddon,
  proposeAddon,
  runWorkflow,
  startAddonRequest,
} from "create-clockify-addon";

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
    entries: { events: ["NEW_TIME_ENTRY"], uses: ["timeEntries.get", "tags.create"] },
  },
};

const invariants = `import { defineInvariants } from "@apet97/clockify-addon-sdk/testing";
export const invariants = defineInvariants({
  invariants: [{ name: "a short entry is tagged once", description: "No entry gets two tags.", check: () => undefined }],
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
    expect(proposal).toMatch(/`tags.create` writes to Clockify .* must make it idempotent/);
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
          },
        },
      }),
    );
    await writeFile(at("workflow/invariants.ts"), invariants);
    await proposeAddon({ directory });
    const proposal = await readFile(at("workflow/PROPOSAL.md"), "utf8");
    expect(proposal).toContain('- Page `components.panel`: sidebar "Tag short entries", ADMINS');
    expect(proposal).toContain(
      "- Route `components.panel.views.csv`, ADMINS, calls `timeEntries.get`.",
    );
    expect(proposal).not.toContain("Page `components.panel.views.csv`");
  });

  it("generates only from an approval that covers the current request, spec, invariants and proposal", async () => {
    const { directory, at } = await started();
    await writeFile(at("addon.spec.json"), JSON.stringify(spec));
    await writeFile(at("workflow/invariants.ts"), invariants);
    await proposeAddon({ directory });

    expect((await refusal(generateApprovedAddon({ directory }))).code).toBe(
      "E_WORKFLOW_UNAPPROVED",
    );
    expect((await refusal(approveAddon({ directory, by: " " }))).item).toBe("--by");
    await approveAddon({ directory, by: "Reviewer" });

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

    await approveAddon({ directory, by: "Reviewer" });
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
      "Use --workflow approve with at most one directory and --by, --json.",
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
    await approveAddon({ directory, by: "Reviewer" });
    await generateApprovedAddon({ directory });
    // The default invariants database is SQLite, which a D1 add-on refuses, so the test opens a local D1.
    const invariantsTest = await readFile(at("tests/invariants.test.ts"), "utf8");
    expect(invariantsTest).toContain("createD1Database(await runtime.getD1Database");
    expect(invariantsTest).toContain("async database()");

    const preview = await buildPreview({ directory, dryRun: true });
    expect(preview.ok).toBe(true);
    expect(preview.bundle.file).toBe("worker.js");
    // The handlers were never verified, so the preview names that as a blocker too.
    expect(preview.blockers).toEqual([
      "Verification has not passed for the approved files and the current code. Run --workflow verify until it passes.",
      "Replace the placeholder D1 database_id in wrangler.toml with the preview database.",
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
      const directory = await mkdtemp(join(tmpdir(), "workflow-example-"));
      onTestFinished(() => rm(directory, { recursive: true, force: true }));
      await cp(join(repository, "examples/short-entries"), directory, {
        recursive: true,
        filter: (path) => !/\/(node_modules|dist)(\/|$)/.test(path),
      });
      await symlink(modules, join(directory, "node_modules"), "dir");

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
      // The run verified this code, so nothing blocks the preview.
      expect(preview.blockers).toEqual([]);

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
});
