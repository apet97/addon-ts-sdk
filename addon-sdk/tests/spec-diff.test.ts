import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  approveAddon,
  generateApprovedAddon,
  proposeAddon,
  runWorkflow,
} from "create-clockify-addon";
import { reviewChanges } from "../../create-clockify-addon/src/spec-diff.mjs";
import { sealOf } from "../../create-clockify-addon/src/workflow.mjs";

const repository = resolve(import.meta.dirname, "../..");
const creatorBin = join(repository, "create-clockify-addon/bin/create-clockify-addon.mjs");

async function folder() {
  const directory = await mkdtemp(join(tmpdir(), "spec-diff-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const at = (name: string) => join(directory, name);
  const edit = async (name: string, change: (text: string) => string) => {
    const text = await readFile(at(name), "utf8");
    const changed = change(text);
    expect(changed).not.toBe(text);
    await writeFile(at(name), changed);
  };
  return {
    directory,
    at,
    edit,
    editSpec: (change: (spec: any) => void) =>
      edit("addon.spec.json", (text) => {
        const spec = JSON.parse(text);
        change(spec);
        return JSON.stringify(spec);
      }),
    approve: () => approveAddon({ directory, by: "Reviewer", unattended: true }),
    /** The bullets of "Changes since the approval" in the written proposal. */
    async listed() {
      const proposal = await readFile(at("workflow/PROPOSAL.md"), "utf8");
      const section = proposal.split("## Changes since the approval\n").at(1)?.split("\n## ")[0];
      return section?.split("\n").filter((line) => line.startsWith("- "));
    },
  };
}

/** A copy of the approved short-entries example, approved again so that the record is this version's own. */
async function shortEntries() {
  const project = await folder();
  for (const name of ["workflow", "addon.spec.json"])
    await cp(join(repository, "examples/short-entries", name), project.at(name), {
      recursive: true,
    });
  await proposeAddon({ directory: project.directory });
  await project.approve();
  return project;
}

const addWebhook = (spec: any) => {
  spec.webhooks.projects = { events: ["NEW_PROJECT"], uses: ["projects.get"] };
};

const propose = (directory: string) =>
  spawnSync(process.execPath, [creatorBin, directory, "--workflow", "propose"], {
    encoding: "utf8",
  });

describe("what changed since the approval", { timeout: 120_000 }, () => {
  it("shows the scope, event and handler of a webhook added to short-entries, and refuses the old approval", async () => {
    const { directory, at, edit, editSpec, approve, listed } = await shortEntries();
    const approved = JSON.parse(await readFile(at("workflow/approval.json"), "utf8"));
    await editSpec(addWebhook);

    const result = await proposeAddon({ directory });
    expect(await listed()).toEqual([
      "- New scope `PROJECT_READ`. `projects.get` needs it.",
      "- New operation `projects.get`. It reads (read, `GET /workspaces/{workspaceId}/projects/{projectId}`) for `webhooks.projects`.",
      "- New webhook `projects`. Events `NEW_PROJECT`, mode reconcile.",
      "- New handler `src/handlers/webhooks.projects.ts`.",
    ]);
    expect(result.approval).toMatchObject({ approvedBy: "Reviewer", current: false });
    expect(result.digest).not.toBe(approved.digest);
    await expect(generateApprovedAddon({ directory })).rejects.toMatchObject({
      code: "E_WORKFLOW_UNAPPROVED",
    });

    // A proposal without its list of changes is not the one to approve.
    await edit("workflow/PROPOSAL.md", (text) =>
      text.replace(/## Changes since the approval[^]*?(?=## Request)/, ""),
    );
    await expect(approve()).rejects.toMatchObject({ code: "E_WORKFLOW" });

    // The new approval covers the list, and the list stays in the approved proposal.
    await proposeAddon({ directory });
    expect((await approve()).digest).toBe(result.digest);
    const run = await runWorkflow({ directory });
    expect(run.steps.find(({ step }) => step === "approval")).toMatchObject({ status: "done" });
    expect(await listed()).toHaveLength(4);

    // The same files proposed without an earlier approval have another digest: it covers the list.
    await rm(at("workflow/approval.json"));
    expect((await proposeAddon({ directory })).digest).not.toBe(result.digest);
    expect(await listed()).toBeUndefined();
  });

  it("says in one line that an approved add-on has no change, also when the edit is undone", async () => {
    const { directory, at, editSpec } = await shortEntries();
    const before = await readFile(at("workflow/PROPOSAL.md"), "utf8");
    const unchanged =
      /^Nothing changed since Reviewer approved this proposal on \S+ \(digest [0-9a-f]{64}\)\.\n$/;
    expect(propose(directory).stdout).toMatch(unchanged);

    await editSpec(addWebhook);
    expect(propose(directory).stdout).toContain("- New scope `PROJECT_READ`");
    await editSpec((spec) => delete spec.webhooks.projects);
    expect(propose(directory).stdout).toMatch(unchanged);
    expect(await readFile(at("workflow/PROPOSAL.md"), "utf8")).toBe(before);
  });

  describe("does not guess when the record keeps no intact copy of what it approved", () => {
    const effect = {
      operation: "projects.get",
      scope: "PROJECT_READ",
      callers: ["webhooks.projects"],
    };
    const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
    /** Each edit would hide a part of the new webhook, or leaves a record that no approval wrote. */
    const edits: Record<string, (record: any) => unknown> = {
      "the spec": (record) => addWebhook(record.approved.spec),
      "the spec with its hash": (record) => {
        addWebhook(record.approved.spec);
        record.files["addon.spec.json"] = sha256("another spec");
      },
      "the effects": (record) => record.approved.effects.push(effect),
      "the scope of an effect": (record) => (record.approved.effects[0].scope = "PROJECT_READ"),
      "the handlers": (record) => record.approved.handlers.push("webhooks.projects"),
      "the invariants": (record) => (record.approved.invariants += "// more\n"),
      "the list of changes": (record) => (record.changes = ["Nothing changed."]),
      "the digest": (record) => (record.digest = sha256("another digest")),
      // Written again as a whole, these still differ from the hashes that the approved digest covers.
      "the spec and the seal": (record) => {
        addWebhook(record.approved.spec);
        record.seal = sealOf(record);
      },
      "the invariants and the seal": (record) => {
        record.approved.invariants += "// more\n";
        record.seal = sealOf(record);
      },
      "the hash of a file and the seal": (record) => {
        record.files["workflow/request.md"] = sha256("another request");
        record.seal = sealOf(record);
      },
      "no copy": (record) => delete record.approved,
      "no seal": (record) => delete record.seal,
      "no spec": (record) => delete record.approved.spec,
      "no invariants": (record) => delete record.approved.invariants,
      "null invariants": (record) => (record.approved.invariants = null),
      "no effects": (record) => delete record.approved.effects,
      "no handlers": (record) => delete record.approved.handlers,
      "a copy that is text": (record) => (record.approved = "abc"),
      "changes that are text": (record) => (record.changes = "abc"),
      "no files": (record) => delete record.files,
      "only a digest": (record) => {
        for (const key of Object.keys(record)) if (key !== "digest") delete record[key];
      },
    };
    it.each(Object.keys(edits))("%s", async (name) => {
      const { directory, edit, editSpec, listed, at } = await shortEntries();
      await editSpec(addWebhook);
      await edit("workflow/approval.json", (text) => {
        const record = JSON.parse(text);
        edits[name]!(record);
        return JSON.stringify(record);
      });
      const { approval } = await proposeAddon({ directory });
      expect(approval?.current).toBe(false);
      expect(await readFile(at("workflow/PROPOSAL.md"), "utf8")).toContain(
        "keeps no intact copy of what it approved, so the changes are unknown. Review the whole proposal.",
      );
      expect(await listed()).toEqual([]);
      await expect(generateApprovedAddon({ directory })).rejects.toMatchObject({
        code: "E_WORKFLOW_UNAPPROVED",
      });
    });
  });

  it("keeps an approval without a copy valid while nothing changed", async () => {
    const { directory, edit } = await shortEntries();
    await edit("workflow/approval.json", (text) => {
      const { approved: _approved, seal: _seal, changes: _changes, ...record } = JSON.parse(text);
      return JSON.stringify(record);
    });
    expect((await proposeAddon({ directory })).approval).toMatchObject({ current: true });
  });

  describe("names a changed invariants file beside another change", () => {
    const invariants = (
      body: string,
    ) => `import { defineInvariants } from "@apet97/clockify-addon-sdk/testing";
${body}`;
    const suite = `const LIMITS = [1, 5];
const TITLE = "a b";
/** Comment one. */
const first = { name: "from a variable", check: () => undefined };
export const invariants = defineInvariants({
  invariants: [first, { name: "the total is right", description: "Zero is fine.", check: () => undefined }],
  steps: [
    { name: "a user saves", run: () => undefined },
    { name: "a user deletes", run: () => undefined },
  ],
});
`;
    const outside =
      "- Changed code or comments in `workflow/invariants.ts` outside the named invariants, steps and faults. Read the file.";
    const deletes = '{ name: "a user deletes", run: () => undefined },';
    it.each<[string, (text: string) => string, string[]]>([
      ["a comma in a list", (text) => text.replace("[1, 5]", "[15]"), [outside]],
      ["a space in a text", (text) => text.replace('"a b"', '"ab"'), [outside]],
      ["a comment", (text) => text.replace("Comment one", "Comment two"), [outside]],
      [
        "an item outside the list",
        (text) =>
          text.replace('variable", check: () => undefined', 'variable", check: () => false'),
        [outside],
      ],
      [
        "the order of the steps",
        (text) =>
          text
            .replace("a user saves", "swap")
            .replace("a user deletes", "a user saves")
            .replace("swap", "a user deletes"),
        ['- Changed order of each step: "a user deletes", "a user saves".'],
      ],
      [
        "a space in the text of a step",
        (text) => text.replace('saves", run: () => undefined', 'saves", run: () => void "a b"'),
        ['- Changed step "a user saves": its code changed.'],
      ],
      [
        "a new step, which moves the others in the list",
        (text) =>
          text.replace(deletes, `${deletes} { name: "a user waits", run: () => undefined },`),
        ['- New step "a user waits".'],
      ],
      ["a dropped step", (text) => text.replace(deletes, ""), ['- Dropped step "a user deletes".']],
      [
        "a description",
        (text) => text.replace("Zero is fine", "Zero is wrong"),
        [
          '- Changed invariant "the total is right": its description was "Zero is fine." and is now "Zero is wrong.".',
        ],
      ],
      [
        "only the layout",
        (text) => text.replace('const TITLE = "a b";', '\nconst TITLE = "a b";'),
        ["- Changed only the order or the layout in `workflow/invariants.ts`. Read the file."],
      ],
    ])("%s", async (_name, change, expected) => {
      const { directory, at, edit, editSpec, approve, listed } = await shortEntries();
      await writeFile(at("workflow/invariants.ts"), invariants(suite));
      await proposeAddon({ directory });
      await approve();
      await edit("workflow/invariants.ts", change);
      await editSpec((spec) => (spec.name = "Other"));
      await proposeAddon({ directory });
      expect(await listed()).toEqual([
        "- Changed spec: `name` was `Short entries` and is now `Other`.",
        ...expected,
      ]);
    });
  });

  it("names changed migrations, job states, invariants, settings and the request", async () => {
    const { directory, at, edit, editSpec, approve, listed } = await folder();
    const table = "CREATE TABLE totals (workspace_id TEXT PRIMARY KEY, seconds BIGINT NOT NULL)";
    await mkdir(at("workflow"));
    await writeFile(at("workflow/request.md"), "# Request\n\nTotal the time.\n");
    await writeFile(
      at("addon.spec.json"),
      JSON.stringify({
        specVersion: 2,
        key: "totals",
        name: "Totals",
        description: "Totals the time.",
        runtime: "node",
        store: "sqlite",
        components: { panel: { type: "sidebar", accessLevel: "ADMINS", uses: ["workspaces.get"] } },
        jobs: { sum: { every: "day", uses: ["workspaces.get"] } },
        migrations: [{ version: 1, statements: [table] }],
      }),
    );
    await writeFile(
      at("workflow/invariants.ts"),
      `import { defineInvariants } from "@apet97/clockify-addon-sdk/testing";
export const invariants = defineInvariants({
  invariants: [
    { name: "the total is right", check: () => undefined },
    { name: "no total is negative", description: "Zero is fine.", check: () => undefined },
  ],
  steps: [{ name: "a user saves an entry", run: () => undefined }],
  faults: [{ kind: "clockify-429" }],
});
`,
    );
    await proposeAddon({ directory });
    await approve();

    await edit("workflow/request.md", (text) => text.replace("the time", "the billable time"));
    await edit("workflow/invariants.ts", (text) =>
      text
        .replace('right", check: () => undefined', 'right", check: () => false')
        .replace("no total is negative", "a total exists")
        .replace(
          '{ kind: "clockify-429" }',
          '{ kind: "clockify-429" }, { kind: "webhook-repeat" }',
        ),
    );
    await editSpec((spec) => {
      spec.components.panel.accessLevel = "EVERYONE";
      spec.migrations[0].statements = [table.replace("BIGINT", "TEXT")];
      spec.migrations.push({
        version: 2,
        statements: ["CREATE INDEX by_seconds ON totals (seconds)"],
      });
      Object.assign(spec.jobs.sum, {
        initial: "idle",
        open: ["running"],
        moves: { idle: ["running"], running: ["idle"] },
        kinds: {
          run: {
            from: ["idle"],
            running: "running",
            succeeded: "idle",
            failed: "idle",
            interrupted: "idle",
          },
        },
      });
    });
    await proposeAddon({ directory });
    const changes = (await listed())!;
    const about = (start: string) => {
      const found = changes.filter((line) => line.startsWith(`- ${start}`));
      expect(found, start).toHaveLength(1);
      return found[0];
    };
    about("Changed request");
    expect(about("Changed job `sum`")).toContain(
      "`states` drops `succeeded`, `failed`, `interrupted`",
    );
    expect(about("Migration needed: job `sum`")).toContain("`succeeded`, `failed`, `interrupted`");
    expect(about("Changed migration `1`")).toContain("Put the change in a new version");
    expect(about("New migration `2`")).toContain("CREATE INDEX by_seconds");
    expect(about('Changed invariant "the total is right"')).toContain("its code changed");
    about('New invariant "a total exists"');
    about('Dropped invariant "no total is negative"');
    about('New fault "webhook-repeat"');
    expect(about("Changed spec: `components.panel.accessLevel`")).toContain(
      "was `ADMINS` and is now `EVERYONE`",
    );
    // Nothing else changed, so nothing else is listed.
    expect(changes).toHaveLength(10);
  });

  it("names a new, a changed and a dropped decision", () => {
    const side = (decisions: object) => ({
      request: "same",
      spec: { decisions },
      effects: [],
      handlers: [],
      outline: { items: [], rest: "" },
    });
    expect(
      reviewChanges(
        side({
          "period.timeZone": { choice: "viewer", by: "answered" },
          "people.managers": { choice: "admins", by: "answered" },
        }),
        side({
          "period.timeZone": { choice: "fixed", by: "answered" },
          "period.weekStart": { choice: "monday", by: "answered" },
        }),
      ),
    ).toEqual([
      'New decision `period.weekStart`. `{"choice":"monday","by":"answered"}`',
      "Dropped decision `people.managers`",
      "Changed decision `period.timeZone`: `choice` was `viewer` and is now `fixed`",
    ]);
  });
});
