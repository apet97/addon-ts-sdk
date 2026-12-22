import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  approveAddon,
  generateApprovedAddon,
  proposeAddon,
  runWorkflow,
} from "create-clockify-addon";
import { reviewChanges } from "../../create-clockify-addon/src/spec-diff.mjs";
import { sealOf } from "../../create-clockify-addon/src/workflow.mjs";
import { madeOnce } from "./made-once";

// Each proposal tries the suite in a process of its own and checks its types, and each generation tries it again. These
// tests are about the changes, and most of them only edit the approval record. So the same suite with the same spec is
// tried and checked once.
vi.mock("../../create-clockify-addon/src/invariants-check.mjs", async (importOriginal) => {
  const check =
    await importOriginal<typeof import("../../create-clockify-addon/src/invariants-check.mjs")>();
  const results = new Map<string, Promise<unknown>>();
  type Plan = { spec: unknown };
  const once = async (part: string, directory: string, plan: Plan, run: () => Promise<unknown>) => {
    const suite = await readFile(join(directory, "workflow/invariants.ts"), "utf8");
    const key = JSON.stringify([part, plan.spec, suite]);
    if (!results.has(key)) results.set(key, run());
    return structuredClone(await results.get(key));
  };
  return {
    ...check,
    loadInvariants: (directory: string, plan: Plan) =>
      once("suite", directory, plan, () => check.loadInvariants(directory, plan)),
    invariantFindings: (typescript: unknown, directory: string, plan: Plan) =>
      once("findings", directory, plan, () => check.invariantFindings(typescript, directory, plan)),
  };
});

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

/** The short-entries example with an approval of its own. */
const approvedShortEntries = madeOnce(async (directory) => {
  for (const name of ["workflow", "addon.spec.json"])
    await cp(join(repository, "examples/short-entries", name), join(directory, name), {
      recursive: true,
    });
  // The example's own approval may be older than its files. Then the proposal lists changes, and these tests need none.
  await rm(join(directory, "workflow/approval.json"));
  // Each proposal tries the setup of the invariants once for each run. These tests are about the spec.
  const rules = join(directory, "workflow/invariants.ts");
  const text = await readFile(rules, "utf8");
  await writeFile(rules, text.replace("defineInvariants({", "defineInvariants({\n  runs: 2,"));
  await proposeAddon({ directory });
  await approveAddon({ directory, by: "Reviewer", unattended: true });
});
async function shortEntries() {
  const project = await folder();
  await approvedShortEntries(project.directory);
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
    ) => `import { defineInvariants, type InvariantWorld } from "@apet97/clockify-addon-sdk/testing";
${body}`;
    const suite = `export const LIMITS = [1, 5];
export const TITLE = "a b";
/** Comment one. */
const first = { name: "from a variable", check: (world: InvariantWorld) => world.compared(1, "a record") };
export const invariants = defineInvariants({
  invariants: [first, { name: "the total is right", description: "Zero is fine.", check: (world) => world.compared(1, "a record") }],
  steps: [
    { name: "a user saves", run: () => undefined },
    { name: "a user deletes", run: () => undefined },
  ],
});
`;
    const approvedSuite = madeOnce(async (directory) => {
      await approvedShortEntries(directory);
      await writeFile(join(directory, "workflow/invariants.ts"), invariants(suite));
      await proposeAddon({ directory });
      await approveAddon({ directory, by: "Reviewer", unattended: true });
    });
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
          text.replace(
            "(world: InvariantWorld) => world.compared(1",
            "(world: InvariantWorld) => world.compared(2",
          ),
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
        (text) => text.replace("export const TITLE", "\nexport const TITLE"),
        ["- Changed only the order or the layout in `workflow/invariants.ts`. Read the file."],
      ],
    ])("%s", async (_name, change, expected) => {
      const { directory, edit, editSpec, listed } = await folder();
      await approvedSuite(directory);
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
    { name: "the total is right", check: (world) => world.compared(1, "a total") },
    { name: "no total is negative", description: "Zero is fine.", check: (world) => world.compared(1, "a record") },
  ],
  removed: [
    { name: "the export is gone", description: "The file store is empty.", check: (world) => world.compared(1, "a file") },
    { name: "the calendar is gone", check: (world) => world.compared(1, "a calendar") },
  ],
  steps: [{ name: "a user saves an entry", run: () => undefined }],
  faults: [{ kind: "clockify-429" }],
});
`,
    );
    // The person who approves reads each rule, also the rules for a removed add-on.
    expect((await proposeAddon({ directory })).invariants).toEqual([
      "the total is right",
      "no total is negative",
      "the export is gone",
      "the calendar is gone",
    ]);
    expect(await readFile(at("workflow/PROPOSAL.md"), "utf8")).toContain(
      "After removal:\n\n- the export is gone: The file store is empty.\n- the calendar is gone\n",
    );
    await approve();

    await edit("workflow/request.md", (text) => text.replace("the time", "the billable time"));
    await edit("workflow/invariants.ts", (text) =>
      text
        .replace('"a total"', '"another total"')
        .replace("no total is negative", "a total exists")
        .replace(/\{\s*name: "the calendar is gone",[^}]*\},/, "")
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
    expect(about("Changed migration `1`")).toContain("put the change in a new version");
    expect(about("New migration `2`")).toContain("CREATE INDEX by_seconds");
    expect(about('Changed invariant "the total is right"')).toContain("its code changed");
    about('New invariant "a total exists"');
    about('Dropped invariant "no total is negative"');
    about('Dropped invariant after removal "the calendar is gone"');
    about('New fault "webhook-repeat"');
    expect(about("Changed spec: `components.panel.accessLevel`")).toContain(
      "was `ADMINS` and is now `EVERYONE`",
    );
    // Nothing else changed, so nothing else is listed.
    expect(changes).toHaveLength(11);
  });

  describe("names each kind of change, alone", () => {
    const side = (part: object = {}) => ({
      request: "same",
      spec: {},
      effects: [] as object[],
      handlers: [] as string[],
      invariants: "",
      outline: { items: [] as object[], rest: "" },
      ...part,
    });
    const effect = (over: object = {}) => ({
      operation: "tags.list",
      request: "GET /tags",
      effect: "read",
      write: false,
      scope: "TAG_READ",
      callers: ["webhooks.a"],
      ...over,
    });
    /** Another operation with the same scope, so that the row is about the operation alone. */
    const kept = effect({ operation: "tags.get" });
    const items = (...found: object[]) => ({
      invariants: JSON.stringify(found),
      outline: { items: found, rest: "" },
    });
    const item = (list: string, name = "one", code = "x") => ({ list, name, code });
    const spec = (part: object) => ({ spec: part });
    const states = ["idle", "running", "succeeded", "failed", "interrupted"];
    const migrate = (id: string, dropped: string) =>
      `Migration needed: job \`${id}\` drops ${dropped}. A stored run in a dropped state or kind makes each read of it throw, so a new migration must move these rows of \`clockify_job_subjects\` first.`;
    const form = (field: object) =>
      spec({
        settings: { kind: "managed", tabs: [{ id: "t", settings: [{ id: "a", ...field }] }] },
      });
    const savedValues =
      "Saved values of setting `a`: an installation whose saved value does not fit the new setting uses its default. The add-on tells `onError` once for each workspace";
    const newVersion =
      "The SDK applies a version once. If the approved version is deployed, its database keeps what it made, so put the change in a new version. If nothing is deployed yet, change this version.";
    const labels = [
      ["invariants", "invariant"],
      ["settled", "invariant when no work is pending"],
      ["upgrade", "invariant after an upgrade"],
      ["removed", "invariant after removal"],
      ["steps", "step"],
      ["faults", "fault"],
    ] as const;

    it.each<[string, object, object, string[]]>([
      ["request", { request: "other" }, {}, ["Changed request. Read it below"]],
      [
        "new scope",
        { effects: [] },
        { effects: [effect()] },
        [
          "New scope `TAG_READ`. `tags.list` needs it",
          "New operation `tags.list`. It reads (read, `GET /tags`) for `webhooks.a`",
        ],
      ],
      [
        "dropped scope",
        { effects: [effect()] },
        { effects: [] },
        ["Dropped scope `TAG_READ`", "Dropped operation `tags.list`"],
      ],
      [
        "new operation that writes, behind an approved scope",
        { effects: [kept] },
        { effects: [kept, effect({ write: true, effect: "create" })] },
        ["New operation `tags.list`. It writes (create, `GET /tags`) for `webhooks.a`"],
      ],
      [
        "dropped operation",
        { effects: [kept, effect()] },
        { effects: [kept] },
        ["Dropped operation `tags.list`"],
      ],
      [
        "changed callers",
        { effects: [effect({ callers: ["webhooks.a", "jobs.b"] })] },
        { effects: [effect({ callers: ["webhooks.a", "jobs.c"] })] },
        ["Changed operation `tags.list`: `callers` adds `jobs.c` and drops `jobs.b`"],
      ],
      [
        "changed scope of an operation",
        { effects: [effect()] },
        { effects: [effect({ scope: "TAG_WRITE" })] },
        [
          "New scope `TAG_WRITE`. `tags.list` needs it",
          "Dropped scope `TAG_READ`",
          "Changed operation `tags.list`: `scope` was `TAG_READ` and is now `TAG_WRITE`",
        ],
      ],
      [
        "new webhook",
        {},
        spec({ webhooks: { a: { events: "NEW_TAG", mode: "once" } } }),
        ["New webhook `a`. Events `NEW_TAG`, mode once"],
      ],
      [
        "dropped webhook",
        spec({ webhooks: { a: { events: ["NEW_TAG"] } } }),
        {},
        ["Dropped webhook `a`"],
      ],
      [
        "changed webhook",
        spec({ webhooks: { a: { events: ["NEW_TAG"] } } }),
        spec({ webhooks: { a: { events: ["NEW_TASK"], mode: "once" } } }),
        [
          "Changed webhook `a`: `events` adds `NEW_TASK` and drops `NEW_TAG`; `mode` was `reconcile` and is now `once`",
        ],
      ],
      ["new handler", {}, { handlers: ["jobs.a"] }, ["New handler `src/handlers/jobs.a.ts`"]],
      [
        "dropped handler",
        { handlers: ["jobs.a"] },
        {},
        ["Dropped handler `src/handlers/jobs.a.ts`"],
      ],
      ["new job", {}, spec({ jobs: { a: {} } }), ["New job `a`. It starts on demand"]],
      [
        "new job with a schedule",
        {},
        spec({ jobs: { a: { every: "day", uses: ["tags.list"] } } }),
        ['New job `a`. `{"every":"day"}`'],
      ],
      ["dropped job", spec({ jobs: { a: {} } }), {}, ["Dropped job `a`"]],
      [
        "changed job",
        spec({ jobs: { a: { every: "day" } } }),
        spec({ jobs: { a: { every: "hour" } } }),
        ["Changed job `a`: `every` was `day` and is now `hour`"],
      ],
      [
        "new job state",
        spec({ jobs: { a: {} } }),
        spec({ jobs: { a: { states: [...states, "paused"] } } }),
        ["Changed job `a`: `states` adds `paused`"],
      ],
      [
        "dropped job state",
        spec({ jobs: { a: { states: [...states, "paused"] } } }),
        spec({ jobs: { a: {} } }),
        ["Changed job `a`: `states` drops `paused`", migrate("a", "`paused`")],
      ],
      [
        "dropped job kind",
        spec({ jobs: { a: { kinds: { run: 1, retry: 1 } } } }),
        spec({ jobs: { a: { kinds: { run: 1 } } } }),
        ["Changed job `a`: `kinds.retry` is gone. It was `1`", migrate("a", "`retry`")],
      ],
      [
        "new migration",
        {},
        spec({ migrations: [{ version: 1, statements: ["A", "B"] }] }),
        ["New migration `1`. Each installed database runs it once: `A`, `B`"],
      ],
      [
        "dropped migration",
        spec({ migrations: [{ version: 1, statements: ["A"] }] }),
        {},
        ["Dropped migration `1`"],
      ],
      [
        "changed migration",
        spec({ migrations: [{ version: 1, statements: ["A"] }] }),
        spec({ migrations: [{ version: 1, statements: ["B"] }] }),
        [`Changed migration \`1\`: \`statements\` adds \`B\` and drops \`A\`. ${newVersion}`],
      ],
      [
        "another store",
        spec({ store: "sqlite" }),
        spec({ store: "postgres" }),
        [
          "Migration needed: the store was `sqlite` and is now `postgres`. The SDK copies no data between stores.",
          "Changed spec: `store` was `sqlite` and is now `postgres`",
        ],
      ],
      ...labels.flatMap<[string, object, object, string[]]>(([list, label]) => [
        [`new ${label}`, {}, items(item(list)), [`New ${label} "one"`]],
        [`dropped ${label}`, items(item(list)), {}, [`Dropped ${label} "one"`]],
        [
          `changed ${label}`,
          items(item(list)),
          items(item(list, "one", "y")),
          [`Changed ${label} "one": its code changed`],
        ],
        [
          `order of each ${label}`,
          items(item(list), item(list, "two")),
          items(item(list, "two"), item(list)),
          [`Changed order of each ${label}: "two", "one"`],
        ],
      ]),
      [
        "invariants code outside the named items",
        { invariants: "a", outline: { items: [], rest: "a" } },
        { invariants: "b", outline: { items: [], rest: "b" } },
        [
          "Changed code or comments in `workflow/invariants.ts` outside the named invariants, steps and faults. Read the file",
        ],
      ],
      [
        "new decision",
        {},
        spec({ decisions: { zone: { choice: "viewer" } } }),
        ['New decision `zone`. `{"choice":"viewer"}`'],
      ],
      [
        "dropped decision",
        spec({ decisions: { zone: { choice: "viewer" } } }),
        {},
        ["Dropped decision `zone`"],
      ],
      [
        "changed decision",
        spec({ decisions: { zone: { choice: "viewer" } } }),
        spec({ decisions: { zone: { choice: "fixed" } } }),
        ["Changed decision `zone`: `choice` was `viewer` and is now `fixed`"],
      ],
      [
        "another field of the spec",
        spec({ icon: "a.svg", name: "One" }),
        spec({ name: "Two", iconPath: "/b.svg" }),
        [
          "Changed spec: `icon` is gone. It was `a.svg`",
          "Changed spec: `iconPath` is new: `/b.svg`",
          "Changed spec: `name` was `One` and is now `Two`",
        ],
      ],
      [
        "dropped choice of a setting",
        form({ type: "DROPDOWN_SINGLE", allowedValues: ["x", "y"] }),
        form({ type: "DROPDOWN_SINGLE", allowedValues: ["x", "z"] }),
        [
          "Changed spec: `settings.tabs.t.settings.a.allowedValues` adds `z` and drops `y`",
          savedValues,
        ],
      ],
      [
        "another type of a setting",
        form({ type: "TXT" }),
        form({ type: "NUMBER" }),
        [
          "Changed spec: `settings.tabs.t.settings.a.type` was `TXT` and is now `NUMBER`",
          savedValues,
        ],
      ],
      [
        "whole numbers only in a setting",
        form({ type: "NUMBER", fractions: true }),
        form({ type: "NUMBER" }),
        [
          "Changed spec: `settings.tabs.t.settings.a.fractions` is gone. It was `true`",
          savedValues,
        ],
      ],
      [
        "new choice of a setting",
        form({ type: "DROPDOWN_SINGLE", allowedValues: ["x"] }),
        form({ type: "DROPDOWN_SINGLE", allowedValues: ["x", "y"] }),
        ["Changed spec: `settings.tabs.t.settings.a.allowedValues` adds `y`"],
      ],
      [
        "only the spelling of the spec",
        spec({ webhooks: { a: { events: "NEW_TAG" } } }),
        spec({ webhooks: { a: { events: ["NEW_TAG"] } } }),
        ["Changed only the order or the layout in `addon.spec.json`. Read the file"],
      ],
      [
        "only what the tool says",
        {},
        {},
        ["Changed only what the tool says about the same files. Review the whole proposal"],
      ],
    ])("%s", (_name, before, after, expected) => {
      expect(reviewChanges(side(before), side(after))).toEqual(expected);
    });
  });
});
