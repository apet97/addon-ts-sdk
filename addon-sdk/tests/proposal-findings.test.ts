import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  AddonSpecError,
  proposeAddon,
  runWorkflow,
  startAddonRequest,
} from "create-clockify-addon";
import { planFacts } from "../../create-clockify-addon/src/spec-rules.mjs";

/** A spec that every later step accepts. Each test plants one mistake in it or in the invariants. */
const spec = {
  specVersion: 2,
  key: "week-goals",
  name: "Week goals",
  description: "Keeps a goal for each person.",
  runtime: "node",
  store: "sqlite",
  components: {
    goals: {
      type: "sidebar",
      accessLevel: "ADMINS",
      uses: ["users.list"],
      actions: { save: { body: { hours: "number" } } },
      views: { rows: {} },
    },
  },
  actions: {
    recount: { accessLevel: "ADMINS", start: "count" },
    cancel: { path: "/api/goals/:goalId/cancel" },
  },
  jobs: { count: { concurrency: "one-per-workspace", uses: ["projects.list"] } },
  webhooks: { projects: { events: ["NEW_PROJECT"], uses: ["projects.list"] } },
  settings: {
    kind: "managed",
    tabs: [
      {
        id: "general",
        name: "General",
        settings: [
          {
            id: "goal",
            name: "Goal",
            type: "NUMBER",
            value: 40,
            description: "Hours that a person logs in one week.",
          },
        ],
        groups: [
          {
            id: "mail",
            title: "Mail",
            settings: [
              { id: "note", name: "Note", type: "TXT", value: "", accessLevel: "EVERYONE" },
            ],
          },
        ],
      },
    ],
  },
  migrations: [
    {
      version: 1,
      statements: [
        "CREATE TABLE goals (workspace_id TEXT NOT NULL, user_id TEXT NOT NULL, hours REAL NOT NULL, PRIMARY KEY (workspace_id, user_id))",
      ],
    },
  ],
};

const suite = ({ step = "", options = "", before = "" } = {}) => `import {
  defineInvariants,
  type InvariantWorld,
} from "@apet97/clockify-addon-sdk/testing";
${before}
export const invariants = defineInvariants({
  invariants: [{ name: "a goal is kept", check: () => undefined }],
  steps: [{ name: "an admin works", async run(world: InvariantWorld) { world.note("start"); ${step} } }],
  ${options}
});
`;

const made: string[] = [];
afterAll(() => Promise.all(made.map((path) => rm(path, { recursive: true, force: true }))));

async function project(next: object = spec, invariants = suite()) {
  const directory = await mkdtemp(join(tmpdir(), "findings-"));
  made.push(directory);
  await startAddonRequest({ directory, request: "Let admins set a goal for each person." });
  await writeFile(join(directory, "addon.spec.json"), JSON.stringify(next));
  await writeFile(join(directory, "workflow/invariants.ts"), invariants);
  return { directory, proposal: join(directory, "workflow/PROPOSAL.md") };
}

/** The proposal's text, which exists only when nothing was found. */
async function proposed(next?: object, invariants?: string) {
  const { directory, proposal } = await project(next, invariants);
  await proposeAddon({ directory });
  return readFile(proposal, "utf8");
}

/** The findings that refuse the proposal. No proposal is written then, so nobody can approve it. */
async function refused(next?: object, invariants?: string) {
  const { directory, proposal } = await project(next, invariants);
  const error = await proposeAddon({ directory }).then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(AddonSpecError);
  const { code, message } = error as AddonSpecError;
  expect(code, message).toBe("E_WORKFLOW_FINDINGS");
  await expect(readFile(proposal, "utf8")).rejects.toThrow("ENOENT");
  return message;
}

describe.concurrent("the findings of a proposal", { timeout: 120_000 }, () => {
  it("accepts the calls, options and faults that the spec and the emulator have", async () => {
    const text = await proposed(
      spec,
      suite({
        before: `const press = (world: InvariantWorld, path: string) => world.action(path, {});
const kinds = ["save"] as const;`,
        step: `await press(world, "/components/goals/actions/save".replace("x", "x"));
          await press(world, "/actions/recount");
          await world.action(\`/api/goals/\${world.random.int(9)}/cancel\`);
          for (const kind of kinds) world.note(kind);
          await world.clock.sendFromComponent("/views/rows?page=2");
          await world.clock.sendComponent("/components/goals");
          await world.clock.sendWebhook("NEW_PROJECT", {});
          await world.clock.sendLifecycle("SETTINGS_UPDATED", { settings: [{ id: "note", name: "Note", value: "x" }] });`,
        options: `faults: [{ kind: "clockify-429", operation: "projects.list", retryAfter: 1 }, { kind: "webhook-lost" }, { kind: "server-error", operation: "tags.create", caller: "user" }],
          emulator: (_seed, { now }) => ({ now, plan: "PRO", seed: { tags: [] }, rateLimit: false }),`,
      }),
    );
    expect(text).toContain("# Proposal: Week goals");
  });

  it("names the plan that an operation needs, and shows the fields that need a higher one", async () => {
    const managers = { ...spec, jobs: { count: { uses: ["users.findUserTeamManagers"] } } };
    expect(await refused(managers)).toContain(
      "plan: Raise minimalSubscriptionPlan in addon.spec.json or remove the operation: users.findUserTeamManagers needs STANDARD (team-managers).",
    );
    expect(await proposed({ ...managers, minimalSubscriptionPlan: "STANDARD" })).toContain(
      "lowest plan STANDARD",
    );

    const entries = { ...spec, jobs: { count: { uses: ["timeEntries.createForUser"] } } };
    const billable =
      /- `timeEntries\.createForUser` works on FREE, the lowest plan, .*BASIC is needed for `billable: true`/;
    expect(await proposed(entries)).toMatch(billable);
    const basic = await proposed({ ...entries, minimalSubscriptionPlan: "BASIC" });
    expect(basic).not.toContain("`billable: true`");
    expect(basic).toContain("PRO is needed for custom fields.");
  });

  it("knows a text for each condition of the SDK's plan table", async () => {
    const client = await realpath(
      resolve(import.meta.dirname, "../../node_modules/@apet97/clockify115-sdk"),
    );
    const { actions } = JSON.parse(
      await readFile(join(client, "../spec/model/plans.json"), "utf8"),
    ) as { actions: Record<string, { when?: { field: string; value: unknown }[] }> };
    const known = new Set(
      (planFacts as [string, object][]).map(([, entity]) => JSON.stringify(entity)),
    );
    const conditions = Object.values(actions).flatMap(({ when }) => when ?? []);
    expect(conditions.length).toBeGreaterThan(0);
    expect(
      conditions.filter(({ field, value }) => !known.has(JSON.stringify({ [field]: value }))),
    ).toEqual([]);
  });

  it("refuses invariants with a type error, by line", async () => {
    const message = await refused(
      spec,
      suite({ step: 'const day: number = "monday"; world.note(day);' }),
    );
    expect(message).toMatch(/E_INVARIANTS_TYPES workflow\/invariants\.ts:\d+ TS2322 /);
    expect(message).toMatch(/TS2345 /);
  });

  it("refuses an option that the harness or the emulator does not know or accept", async () => {
    const message = await refused(
      spec,
      suite({
        options: `setle: () => undefined, runs: 0, upgrade: { from: 1 },
          faults: [{ kind: "clockify-492" }, { kind: "clockify-429", operaton: "projects.list" }, { kind: "webhook-lost", operation: "projects.list" }],`,
      }),
    );
    expect(message).toContain('invariants has the unknown name "setle", which has no effect.');
    expect(message).toContain("runs is 0. Use a whole number from 1.");
    expect(message).toContain("upgrade.from is 1, but addon.spec.json has no migration after it");
    expect(message).toMatch(/"clockify-492"} has an unknown kind\. Use one of .*clockify-429/);
    expect(message).toContain('has the unknown name "operaton"');
    expect(message).toMatch(/"webhook-lost".* has the unknown name "operation"/);
  });

  it("builds the emulator of each run, so a wrong value shows before the approval", async () => {
    const options = async (emulator: string, faults = "[]") =>
      refused(spec, suite({ options: `emulator: ${emulator}, faults: ${faults},` }));
    const [names, ranges, plan, seeded, fault] = await Promise.all([
      options('{ timezone: "UTC", seed: { entris: [] }, decisions: "guess" }'),
      options("{ dispatchTimeoutMs: 60_000 }"),
      options('{ plan: "GOLD" }'),
      options('(seed) => ({ timeZone: seed === 7 ? "Mars/Olympus" : "UTC" })'),
      options("{}", '[{ kind: "server-error", status: 404 }]'),
    ]);
    expect(names).toContain('emulator has the unknown name "timezone"');
    expect(names).toContain('emulator.seed has the unknown name "entris"');
    expect(names).toContain('emulator.decisions is "guess". Use one of recorded, model.');
    expect(ranges).toContain("Use a dispatchTimeoutMs value between 1 and 30000.");
    expect(plan).toContain('emulator.plan is "GOLD". Use one of FREE, ');
    expect(seeded).toMatch(/E_INVARIANTS_OPTION .*seed 7: Use an IANA timeZone/);
    expect(fault).toContain("status must be an integer from 500 to 599.");
  });

  it("refuses a step that calls a part which the spec does not have", async () => {
    const message = await refused(
      spec,
      suite({
        before: `const press = (world: InvariantWorld, name: string) => world.action(\`/actions/\${name}\`, {});`,
        step: `await world.action("/actions/save");
          await press(world, "recuont");
          await press(world, "recount");
          await world.clock.sendFromComponent("/views/list");
          await world.clock.sendComponent("/components/goal");
          await world.clock.sendWebhook("NEW_CLIENT", {});
          await world.clock.sendLifecycle("SETTINGS_UPDATED", { settings: [{ id: "gaol", name: "Goal", value: 1 }] });`,
        options: 'faults: [{ kind: "clockify-429", operation: "projects.lst" }],',
      }),
    );
    expect(message).toContain('calls the action "/actions/recuont", which the spec does not have.');
    expect(message).not.toContain('the action "/actions/recount"');
    expect(message).toContain('calls "/views/list", which is no action or view of the spec.');
    expect(message).toContain('opens the page "/components/goal"');
    expect(message).toContain('sends the webhook "NEW_CLIENT"');
    expect(message).toContain('changes the setting "gaol"');
    expect(message).toContain("no uses list of addon.spec.json has projects.lst");
  });

  it("shows each POST route and each setting with its description and access level", async () => {
    const text = await proposed();
    expect(text).toContain(
      "- Route `actions.recount`, POST `/actions/recount`, ADMINS, starts `jobs.count`.",
    );
    // A page's action follows the access level of its page.
    expect(text).toMatch(/- Route `components\.goals\.actions\.save`, POST `[^`]+`, ADMINS\./);
    expect(text).toContain("- Route `actions.cancel`, POST `/api/goals/:goalId/cancel`, EVERYONE.");
    expect(text).toContain(
      '- `goal` "Goal" (NUMBER, default 40, ADMINS can change it): Hours that a person logs in one week.',
    );
    expect(text).toContain('- `note` "Note" (TXT, default "", EVERYONE can change it)');
  });

  it("runs the migrations, and shows a table that uninstall cannot empty", async () => {
    const migrations = (...statements: string[]) => ({
      ...spec,
      migrations: [...spec.migrations, { version: 2, statements }],
    });
    expect(await refused(migrations("ALTER TABLE goal ADD COLUMN note TEXT"))).toMatch(
      /E_MIGRATION_FAILS addon\.spec\.json: migration 2 fails on an empty sqlite database: .*goal/,
    );
    const text = await proposed(
      migrations("CREATE TABLE rates (code TEXT NOT NULL PRIMARY KEY, rate REAL NOT NULL)"),
    );
    expect(text).toContain("The table `rates` has no `workspace_id` column");
    expect(text).toContain("Uninstall deletes the workspace's rows from `goals`.");
  });

  it("runs the statements of the add-on's own store", async () => {
    const stored = (store: string, runtime: string, text: string) => ({
      ...spec,
      runtime,
      store,
      migrations: [
        {
          version: 3,
          statements: [{ sqlite: "SELECT 1", postgres: "SELECT 1", d1: "SELECT 1", [store]: text }],
        },
      ],
    });
    expect(await refused(stored("d1", "worker", "CREATE TABEL goals (id TEXT)"))).toMatch(
      /migration 3 fails on an empty sqlite database: .*TABEL/,
    );
    const linked = `CREATE TABLE goals (workspace_id TEXT NOT NULL, addon_id TEXT NOT NULL, at TIMESTAMPTZ,
      FOREIGN KEY (workspace_id, addon_id) REFERENCES clockify_installations(workspace_id, addon_id) ON DELETE CASCADE)`;
    expect(await proposed(stored("postgres", "node", linked))).toContain(
      "runs them only when `CLOCKIFY_TEST_POSTGRES_URL` names a test database",
    );
    if (process.env.CLOCKIFY_TEST_POSTGRES_URL)
      expect(await refused(stored("postgres", "node", "CREATE TABLE goals (at DATETIME)"))).toMatch(
        /migration 3 fails on an empty postgres database: .*datetime/,
      );
  });

  it("gives everything that the audit reads from the spec, and the open questions, in one list", async () => {
    const next = {
      ...spec,
      key: "replace-with-your-unique-addon-key",
      store: "memory",
      jobs: undefined,
      migrations: undefined,
      actions: undefined,
      components: { goals: { type: "sidebar", uses: ["users.findUserTeamManagers"] } },
    };
    const message = await refused(next, suite({ step: 'await world.action("/actions/save");' }));
    for (const part of ["plan: ", "storage: ", "key: ", "E_INVARIANTS_UNKNOWN_PART"])
      expect(message).toContain(part);
    expect(message).toContain("The proposal will also ask: ");
    const { directory } = await project(next);
    expect(await runWorkflow({ directory })).toMatchObject({ ok: false, stoppedAt: "proposal" });
  });
});
