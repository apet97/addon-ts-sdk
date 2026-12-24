import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  AddonSpecError,
  approveAddon,
  proposeAddon,
  runWorkflow,
  startAddonRequest,
} from "create-clockify-addon";
import { planFacts } from "../src/testing/plan-limits";
import { planRule } from "../../create-clockify-addon/src/spec-rules.mjs";
import { storedTables } from "../../create-clockify-addon/src/stored-tables.mjs";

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
  invariants: [{ name: "a goal is kept", check: (world: InvariantWorld) => world.compared(1, "a goal") }],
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

describe.concurrent("the findings of a proposal", { timeout: 300_000 }, () => {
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
    const holidays = { ...spec, jobs: { count: { uses: ["holidays.list"] } } };
    expect(await refused(holidays)).toContain(
      "plan: Raise minimalSubscriptionPlan in addon.spec.json or remove the operation: holidays.list needs STANDARD (time-off).",
    );
    expect(await proposed({ ...holidays, minimalSubscriptionPlan: "STANDARD" })).toContain(
      "lowest plan STANDARD",
    );

    const entries = { ...spec, jobs: { count: { uses: ["timeEntries.create"] } } };
    expect(await proposed(entries)).toMatch(
      /- `timeEntries\.create` works on FREE, the lowest plan, .*BASIC is needed for `billable: true`/,
    );
    const basic = await proposed({
      ...spec,
      jobs: { count: { uses: ["timeEntries.createForUser"] } },
      minimalSubscriptionPlan: "BASIC",
    });
    expect(basic).not.toContain("`billable: true`");
    expect(basic).toContain("PRO is needed for custom fields.");
  });

  it("refuses a webhook or a job that changes other people's records on a plan without this feature", async () => {
    const example = JSON.parse(
      await readFile(
        resolve(import.meta.dirname, "../../examples/long-entry-flag/addon.spec.json"),
        "utf8",
      ),
    );
    const on = (minimalSubscriptionPlan: string, parts: object = example) =>
      planRule(import.meta.dirname, { minimalSubscriptionPlan }, parts);
    expect(on("FREE")).toEqual({
      id: "plan",
      status: "fail",
      message:
        "Raise minimalSubscriptionPlan in addon.spec.json or remove the operation: timeEntries.update needs BASIC (time-tracking, edit-time-for-others) for the record of another user, and webhooks.entries acts for the whole workspace.",
    });
    expect(on("BASIC").status).toBe("pass");
    // The proposal says it before a person reads it.
    const uses = ["timeEntries.createForUser"];
    expect(await refused({ ...spec, jobs: { count: { uses } } })).toContain(
      "plan: Raise minimalSubscriptionPlan in addon.spec.json or remove the operation: timeEntries.createForUser needs BASIC (time-tracking, add-time-for-others) for the record of another user, and jobs.count acts for the whole workspace.",
    );
    // A projection calls its handlers with the same token as a webhook or a job.
    expect(
      on("FREE", {
        projections: { entries: { source: "timeEntries", running: false, changed: { uses } } },
      }),
    ).toMatchObject({
      status: "fail",
      message: expect.stringContaining("projections.entries.changed acts for the whole workspace."),
    });
    // An action works with the rights of the person who starts it, and that person's own records need no plan.
    expect(on("FREE", { actions: { log: { uses } } })).toEqual({
      id: "plan",
      status: "warn",
      message:
        "timeEntries.createForUser needs BASIC (time-tracking, add-time-for-others) for the record of another user. If actions.log can change one, raise minimalSubscriptionPlan in addon.spec.json.",
    });
  });

  it("asks an add-on that reads approvals for the plan that has them", () => {
    const repository = resolve(import.meta.dirname, "../..");
    const approval = JSON.parse(
      readFileSync(join(repository, "examples/client-approval/addon.spec.json"), "utf8"),
    ) as { minimalSubscriptionPlan: string };
    const rule = (minimalSubscriptionPlan: string) =>
      planRule(repository, { minimalSubscriptionPlan }, approval);
    expect(rule("FREE")).toMatchObject({
      status: "fail",
      message: expect.stringContaining("approvals.list needs STANDARD"),
    });
    expect(rule(approval.minimalSubscriptionPlan)).toMatchObject({ status: "pass" });
  });

  it("knows a text for each condition of the SDK's plan table", async () => {
    const client = await realpath(
      resolve(import.meta.dirname, "../../node_modules/@apet97/clockify115-sdk"),
    );
    const { actions } = JSON.parse(
      await readFile(join(client, "../spec/model/plans.json"), "utf8"),
    ) as { actions: Record<string, { when?: { field: string; value: unknown }[] }> };
    const known = new Set(planFacts.map(([, entity]) => JSON.stringify(entity)));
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

  it("refuses a rule that compares with a time as text, which never fails", async () => {
    const message = await refused(
      spec,
      suite({
        before: 'import { clockHourIn } from "@apet97/clockify-addon-sdk/define";',
        step: 'if (world.now() < +clockHourIn("2026-12-04", 15, "UTC")) world.note("closed");',
      }),
    );
    expect(message).toMatch(
      /E_TIME_TEXT workflow\/invariants\.ts:\d+ .*\+clockHourIn\("2026-12-04", 15, "UTC"\)\. .*Date\.parse/,
    );
  });

  it("refuses invariants that the lint of the project refuses, before a person approves them", async () => {
    const message = await refused(
      spec,
      suite({
        before:
          'const unused = 1; export const pay = (type: "REGULAR" | "BREAK") => { switch (type) { case "REGULAR": return 1; } return 0; };',
        step: "const [first] = [1, 2].filter((n) => n > world.random.int(3)); if (first === undefined) return; if (first === null) return;",
      }),
    );
    expect(message).toMatch(
      /E_INVARIANTS_LINT workflow\/invariants\.ts:\d+ @typescript-eslint\/no-unused-vars 'unused' .* npm run lint refuses this\./,
    );
    // The rule that reads the types runs too. A guard is no finding, also when the type says that it is not needed.
    expect(message).toMatch(/switch-exhaustiveness-check .*"BREAK"/);
    expect(message.match(/npm run lint refuses this/g)).toHaveLength(2);
  });

  it("lints the invariants with the config of the project, which the author can change", async () => {
    const { directory, proposal } = await project(
      spec,
      suite({ before: "export const loose: any = 1;" }),
    );
    const rules = (any: string, exported: string) =>
      writeFile(
        join(directory, "eslint.config.mjs"),
        `import tseslint from "typescript-eslint";
export default [
  ...tseslint.configs.recommended,
  { files: ["**/*.ts"], languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } } },
  { files: ["workflow/**/*.ts"], rules: { "@typescript-eslint/no-explicit-any": "${any}", "no-restricted-syntax": ["${exported}", "ExportNamedDeclaration"] } },
];`,
      );
    await expect(proposeAddon({ directory })).rejects.toThrow(
      /E_INVARIANTS_LINT .*no-explicit-any/,
    );
    await rules("off", "off");
    await expect(proposeAddon({ directory })).rejects.toThrow(
      /E_SPEC_PEER eslint\.config\.mjs — Cannot find package 'typescript-eslint'.*npm install/,
    );
    await symlink(
      resolve(import.meta.dirname, "../../node_modules"),
      join(directory, "node_modules"),
    );
    // The next command of a person is a new process. In this one, Node 22 keeps the failed import of an unchanged file.
    await rules("off", "off");
    await proposeAddon({ directory });
    expect(await readFile(proposal, "utf8")).toContain("Week goals");
    await rules("off", "error");
    await expect(proposeAddon({ directory })).rejects.toThrow(
      /E_INVARIANTS_LINT .*no-restricted-syntax/,
    );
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
    const setting = async (world: string) =>
      refused(spec, suite({ options: `setting: ${world},` }));
    const [names, ranges, plan, seeded, fault, heldPlan, heldNames, heldZone] = await Promise.all([
      options('{ timezone: "UTC", seed: { entris: [] }, decisions: "guess" }'),
      options("{ dispatchTimeoutMs: 60_000 }"),
      options('{ plan: "GOLD" }'),
      options('(seed) => ({ timeZone: seed === 7 ? "Mars/Olympus" : "UTC" })'),
      options("{}", '[{ kind: "server-error", status: 404 }]'),
      setting('{ plan: "GOLD" }'),
      setting('{ weekstart: "SUNDAY" }'),
      setting('{ timeZone: "Mars/Olympus" }'),
    ]);
    expect(names).toContain('emulator has the unknown name "timezone"');
    expect(names).toContain('emulator.seed has the unknown name "entris"');
    expect(names).toContain('emulator.decisions is "guess". Use one of recorded, model.');
    expect(ranges).toContain("Use a dispatchTimeoutMs value between 1 and 30000.");
    expect(plan).toContain('emulator.plan is "GOLD". Use one of FREE, ');
    expect(seeded).toMatch(/E_INVARIANTS_OPTION .*seed 7: Use an IANA timeZone/);
    expect(fault).toContain("status must be an integer from 500 to 599.");
    expect(heldPlan).toContain('setting.plan is "GOLD". Use one of FREE, ');
    expect(heldNames).toContain('invariants.setting has the unknown name "weekstart"');
    expect(heldZone).toMatch(/E_INVARIANTS_OPTION .*Use an IANA timeZone/);
  });

  it("refuses numbers and names that make the harness test less than they say", async () => {
    const message = await refused(
      spec,
      suite({
        options: `length: 0, faultRate: 2, seed: 1.5, faults: [{ kind: "webhook-lost", remaining: -3 }],
          settled: [{ name: "a rule", imediate: true, check: () => undefined }],
          steps: [{ name: "slow", wieght: 2, run() {} }, { name: "never", weight: -1, run() {} }, { name: "no number", weight: Number.NaN, run() {} }],`,
      }).replace(/ {2}steps: \[\{ name: "an admin works".*\n/, ""),
    );
    expect(message).toContain("length is 0. Use a whole number from 1.");
    expect(message).toContain("faultRate is 2. Use a number from 0 to 1.");
    expect(message).toContain("seed is 1.5. Use a whole number.");
    expect(message).toMatch(/remaining of the fault .* is -3\. Use a whole number from 1\./);
    expect(message).toContain('the rule "a rule" has the unknown name "imediate"');
    expect(message).toContain('the step "slow" has the unknown name "wieght"');
    expect(message).toContain('weight of the step "never" is -1. Use a number from 0.');
    expect(message).toContain('weight of the step "no number" is NaN. Use a number from 0.');
    expect(
      await refused(spec, suite().replace('name: "an admin works",', "$& weight: 0,")),
    ).toContain("Give at least one step a positive weight.");
  });

  describe("a rule that never says what it compared", () => {
    const rule = (check: string, before = "") =>
      suite({ before }).replace(/check: .* }\],/, () => `check: ${check} }],`);
    /** One more rule beside the one of the suite. */
    const beside = (before: string, more: string) =>
      suite({ before }).replace("}],", () => `}, ${more}],`);
    const silent = (name = "a goal is kept") =>
      new RegExp(
        `E_INVARIANTS_NOT_COMPARED workflow/invariants\\.ts:\\d+ the rule "${name}" never says what it compared.*world\\.compared\\(`,
      );

    it.each<[how: string, invariants: string, name?: string]>([
      ["without a parameter", rule("() => undefined")],
      ["with the type of the world", rule("(world: InvariantWorld) => { world.note('looked'); }")],
      [
        "with a helper that has the type too",
        rule(
          "(world: InvariantWorld) => look(world)",
          "const look = (world: InvariantWorld) => { world.note('looked'); };",
        ),
      ],
      [
        "with a function of Node.js",
        rule(
          "(world: InvariantWorld) => assert.ok(world.random)",
          'import assert from "node:assert/strict";',
        ),
      ],
      [
        "with a helper that calls itself",
        rule("() => count(3)", "function count(left: number): void { if (left) count(left - 1); }"),
      ],
      [
        "in a list with a name",
        beside('const rules = [{ name: "a goal is seen", check: () => undefined }];', "...rules"),
        "a goal is seen",
      ],
    ])("refuses it %s", async (_how, invariants, name) => {
      expect(await refused(spec, invariants)).toMatch(silent(name));
    });

    it("refuses it when no work is pending, after an upgrade and after removal", async () => {
      const quiet = (name: string) => `{ name: "${name}", check: () => undefined }`;
      const next = { version: 2, statements: ["CREATE INDEX by_hours ON goals (hours)"] };
      const message = await refused(
        { ...spec, migrations: [...spec.migrations, next] },
        suite({
          options: `settled: [${quiet("no count waits")}],
            removed: [${quiet("no goal is left")}],
            upgrade: { from: 1, invariants: [${quiet("the old goals are kept")}] },`,
        }),
      );
      for (const name of ["no count waits", "no goal is left", "the old goals are kept"])
        expect(message).toMatch(silent(name));
      expect(message).not.toMatch(silent());
    });

    it.each([
      [
        "through helpers of the file",
        rule(
          "(world: InvariantWorld) => check(world)",
          `const goals = (world: InvariantWorld) => world.compared(1, "a goal");
const check = (world: InvariantWorld) => goals(world);`,
        ),
      ],
      ["with a part of the world", rule('({ compared }: InvariantWorld) => compared(1, "a goal")')],
      [
        "with a function that a helper gets as a value",
        rule(
          "(world: InvariantWorld) => [world].forEach(goals)",
          'const goals = (world: InvariantWorld) => { world.compared(1, "a goal"); };',
        ),
      ],
      [
        "with a function that makes the rule",
        beside(
          `const kept = (name: string) => ({
  name,
  check: (world: InvariantWorld) => world.compared(1, name),
});`,
          'kept("a goal is seen")',
        ),
      ],
    ])("accepts a rule that says it %s", async (_how, invariants) => {
      expect(await proposed(spec, invariants)).toContain("# Proposal");
    });
  });

  it("shows the reviewer which defaults of the harness the author leaves out, and why", async () => {
    const options = `defaults: {
      "a year passes": { leaveOut: "Goals are for one month" },
      "a week passes": { weight: 3 },
    },`;
    const text = await proposed(spec, suite({ options }));
    expect(text).toContain("- Left out: a year passes. Reason: Goals are for one month");
    expect(text).toContain("- a week passes: 3 times as often.");
    expect(
      await refused(spec, suite({ options: 'defaults: { "a day passes": { weight: 3 } },' })),
    ).toContain("a day passes");
    expect(
      await refused(spec, suite({ options: 'defaults: { "a year passes": { leaveOut: "" } },' })),
    ).toContain("leaveOut reason in words");
  });

  it("shows the reviewer which write no run of the invariants makes, and why", async () => {
    const options = `untriedWrites: {
      "jobs.count projects.update": "Clockify refuses it on each plan of the emulator",
    },`;
    expect(await proposed(spec, suite({ options }))).toContain(
      "- No run makes the write jobs.count projects.update. Reason: Clockify refuses it on each plan of the emulator",
    );
  });

  it.each([
    [
      "the reason",
      'const reason = "Goals are for one month";',
      'defaults: { "a year passes": { leaveOut: reason } },',
      "- Left out: a year passes. Reason: Goals are for one month",
    ],
    [
      "all of them",
      'const defaults = { "a year passes": { leaveOut: "Goals are for one month" } };',
      "defaults,",
      "- Left out: a year passes. Reason: Goals are for one month",
    ],
    [
      "the weight",
      "const often = 3;",
      'defaults: { "a year passes": { weight: often } },',
      "- a year passes: 3 times as often.",
    ],
  ])(
    "shows the reviewer a default that a variable holds: %s",
    async (_what, before, options, line) => {
      expect(await proposed(spec, suite({ before, options }))).toContain(line);
    },
  );

  it("shows the reviewer which page shows IDs, and why", async () => {
    const reason = "The form asks for the ID of a person";
    const shown = `- Left out: names on \`/components/goals\`. Reason: ${reason}`;
    const options = `showsIds: { "/components/goals": "${reason}" },`;
    expect(await proposed(spec, suite({ options }))).toContain(shown);
    const before = `const why = "${reason}";`;
    expect(
      await proposed(spec, suite({ before, options: 'showsIds: { "/components/goals": why },' })),
    ).toContain(shown);
    expect(
      await refused(spec, suite({ options: options.replace("/components/goals", "/goals") })),
    ).toContain(
      "showsIds names /goals, which is no page of the add-on. Its pages: /components/goals.",
    );
  });

  it("refuses invariants that throw while they load", async () => {
    const message = await refused(
      spec,
      suite({ before: 'if (Date.now() > 0) throw new Error("no fixture");' }),
    );
    expect(message).toContain("E_INVARIANTS_LOAD workflow/invariants.ts does not load: no fixture");
  });

  it("lets the invariants import what generate writes, before it exists", async () => {
    const decided = {
      ...spec,
      decisions: {
        "people.viewers": { choice: "admins", by: "defaulted", reason: "Goals are for admins." },
      },
    };
    const before = (key: string) => `import { decisions } from "../src/generated/decisions.js";
import { tokenCodec } from "../src/generated/codec.js";
import { addon } from "../src/generated/addon.js";
export const generated = [decisions[${key}], addon, tokenCodec];`;
    expect(await proposed(decided, suite({ before: before('"people.viewers"') }))).toContain(
      "# Proposal",
    );
    expect(await refused(decided, suite({ before: before('"people.viewer"') }))).toMatch(
      /E_INVARIANTS_TYPES workflow\/invariants\.ts:\d+ TS\d+ .*people\.viewer/,
    );
    expect(
      await refused(spec, suite({ before: 'import { goal } from "../src/lib/goal.js"; goal();' })),
    ).toMatch(/TS2307 .*Put other code into workflow\/invariants\.ts\./);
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

  it("reads an unknown part through the usual ways to write a call", async () => {
    const message = await refused(
      spec,
      suite({
        before: `const PATHS = { save: "/actions/object" };
const settings = [{ id: "listed", name: "Goal", value: 1 }];
const base = "/actions/";`,
        step: `await world.action(base + "sum");
          await world.action(PATHS.save);
          await world.action(PATHS["save"].length ? "/actions/either" : "/actions/recount");
          for (const path of ["/actions/loop", "/actions/recount"]) await world.action(path);
          for (const { path } of [{ path: "/actions/item" }]) await world.action(path);
          const { action } = world; await action("/actions/taken");
          const act = world.action; await act("/actions/alias");
          await world["action"]("/actions/key");
          await world.clock.sendWebhook("NEW_PROJECT", {}, { path: "/webhooks/other" });
          await world.clock.sendLifecycle("SETTINGS_UPDATED", { settings });`,
      }),
    );
    for (const name of ["sum", "object", "either", "loop", "item", "taken", "alias", "key"])
      expect(message).toContain(`calls the action "/actions/${name}", which the spec does not`);
    expect(message).not.toContain('the action "/actions/recount"');
    expect(message).toContain('sends a webhook to "/webhooks/other"');
    expect(message).toContain('changes the setting "listed"');
  });

  it("accepts a call whose path the source shows only in part", async () => {
    const text = await proposed(
      spec,
      suite({
        before: `const go = (world: InvariantWorld, path: string) => { path = \`/actions/\${path}\`; return world.action(path); };
const send = (world: InvariantWorld, kind: string, name: string, method: "GET" | "POST") =>
  world.clock.sendFromComponent(\`/\${kind}/\${name}\`, { method });
const PATHS = { first: "/none" };
const change = (paths: { first: string }) => { paths.first = "/actions/recount"; };
const queue = ["/none"];`,
        step: `let path = ""; if (world.random.chance(0.5)) path = "/actions/recount"; else path = "/api/goals/1/cancel";
          await world.action(path);
          let sum = "/actions"; sum += "/recount"; await world.action(sum);
          await go(world, "recount");
          await send(world, "actions", "recount", "POST"); await send(world, "views", "rows", "GET");
          change(PATHS); await world.action(PATHS.first);
          queue[0] = "/actions/recount"; for (const next of queue) await world.action(next);`,
      }),
    );
    expect(text).toContain("# Proposal: Week goals");
  });

  it("refuses a request from a page with a method that the route does not take", async () => {
    const message = await refused(
      spec,
      suite({
        step: `await world.clock.sendFromComponent("/actions/recount");
          await world.clock.sendFromComponent("/views/rows", { method: "POST" });
          await world.clock.sendFromComponent("/actions/recount", { method: "POST", body: {} });`,
      }),
    );
    expect(message).toContain('sends GET to "/actions/recount", which takes only POST.');
    expect(message).toContain('sends POST to "/views/rows", which takes only GET.');
    expect(message).toContain("2 findings");
  });

  it("checks the files again before the approval, since the proposal does not show each change", async () => {
    // The answers to the questions that this spec raises. Without them no approval is possible.
    const answer = (choice: string) => ({ choice, by: "defaulted", reason: "The usual reading." });
    const decided = {
      ...spec,
      decisions: {
        "people.viewers": answer("admins"),
        "people.inactiveUsers": answer("active-only"),
        "records.archivedProjects": answer("active-only"),
        "settings.zero": answer("value"),
      },
    };
    const { directory } = await project(decided);
    const file = join(directory, "workflow/invariants.ts");
    await proposeAddon({ directory });
    const good = await readFile(file, "utf8");
    const approve = () => approveAddon({ directory, by: "Reviewer", unattended: true });
    await writeFile(file, good.replace('world.note("start")', 'world.action("/actions/none")'));
    await expect(approve()).rejects.toThrow('calls the action "/actions/none"');
    expect(await runWorkflow({ directory })).toMatchObject({ ok: false, stoppedAt: "proposal" });

    await writeFile(file, good);
    const later = { version: 2, statements: ["ALTER TABLE goals ADD COLUMN hours REAL"] };
    const next = { ...decided, migrations: [...spec.migrations, later] };
    await writeFile(join(directory, "addon.spec.json"), JSON.stringify(next));
    await expect(approve()).rejects.toThrow("E_MIGRATION_FAILS");
    await expect(readFile(join(directory, "workflow/approval.json"))).rejects.toThrow("ENOENT");

    await writeFile(join(directory, "addon.spec.json"), JSON.stringify(decided));
    expect(await approve()).toMatchObject({ approvedBy: "Reviewer" });
  });

  it("names a place for a missing package that generate accepts", async () => {
    const { directory } = await project();
    const place = await realpath(await mkdtemp(join(tmpdir(), "creator-")));
    made.push(place);
    const repository = resolve(import.meta.dirname, "../..");
    const creator = join(place, "creator/node_modules/create-clockify-addon");
    await cp(join(repository, "create-clockify-addon"), creator, {
      recursive: true,
      filter: (path) => !path.includes("node_modules"),
    });
    const link = async (folder: string, name: string) => {
      const at = join(place, folder, "node_modules", name);
      await mkdir(dirname(at), { recursive: true });
      await symlink(await realpath(join(repository, "node_modules", name)), at, "dir");
    };
    const scope = "@apet97/clockify";
    for (const name of [
      `${scope}-addon-sdk`,
      `${scope}115-sdk`,
      "prettier",
      "typescript",
      "eslint",
      "typescript-eslint",
    ])
      await link("creator", name);
    const propose = (folder: string) =>
      spawnSync(
        process.execPath,
        [join(creator, "bin/create-clockify-addon.mjs"), directory, "--workflow", "propose"],
        { cwd: join(place, folder), encoding: "utf8" },
      );
    await mkdir(join(place, "run"));
    expect(propose("run").stderr).toContain("Install tsx beside create-clockify-addon");
    await link("creator", "tsx");
    expect(propose("run").stderr).toMatch(
      /Install @apet97\/clockify115-testkit beside create-clockify-addon, or in another folder and run the command from there\. Do not run npm install in /,
    );
    await link("run", `${scope}115-testkit`);
    const { status, stderr } = propose("run");
    expect(status, stderr).toBe(0);
    expect(stderr).not.toContain("Install ");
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
      '- `goal` "Goal" (NUMBER, whole numbers only, default 40, ADMINS can change it): Hours that a person logs in one week.',
    );
    expect(text).toContain('- `note` "Note" (TXT, default "", EVERYONE can change it)');
  });

  it("says that anyone with the link can open a link route", async () => {
    const text = await proposed({
      ...spec,
      description: undefined,
      links: {
        review: { submit: true, uses: ["projects.list"] },
        feed: { path: "/f", feed: true },
      },
    });
    expect(text).toContain(
      "- Route `links.review`, GET `/links/review`, anyone with the link, calls `projects.list`.",
    );
    expect(text).toContain(
      "- Route `links.review.submit`, POST `/links/review`, anyone with the link, calls",
    );
    expect(text).toContain("- Route `links.feed`, GET `/f`, anyone with the link.");
    expect(text).toContain("Add to addon.spec.json: description, iconPath.");
  });

  it("names who can delete or overwrite a record in Clockify", async () => {
    const text = await proposed({
      ...spec,
      actions: {
        ...spec.actions,
        fix: { uses: ["timeEntries.delete", "timeEntries.updateForUser"] },
      },
      lifecycle: { installed: { start: "count" } },
      jobs: { count: { every: "hour", uses: ["projects.update", "tags.create"] } },
      links: { review: { submit: true, uses: ["approvals.updateStatus"] } },
      minimalSubscriptionPlan: "STANDARD",
    });
    expect(text).toContain(
      "- `timeEntries.delete` deletes a record in Clockify, which can belong to another person. It runs in `actions.fix` (EVERYONE).",
    );
    expect(text).toContain("- `timeEntries.updateForUser` overwrites a record in Clockify");
    expect(text).toContain(
      "It runs in `jobs.count` (a schedule; each installation; `actions.recount`, ADMINS).",
    );
    expect(text).toContain("- Lifecycle `lifecycle.installed`, starts `jobs.count`.");
    expect(text).toContain("`links.review.submit` (anyone with the link)");
    expect(text).not.toMatch(/`(?:tags\.create|projects\.list)` (?:deletes|overwrites)/);
  });

  it("shows a projection with its handlers, its table and who starts its job, and knows the lists and the calls of the SDK", async () => {
    const text = await proposed(
      {
        ...spec,
        actions: {
          ...spec.actions,
          refresh: { accessLevel: "ADMINS", start: "projection.entries" },
        },
        lifecycle: { installed: { start: "projection.entries" } },
        projections: {
          entries: {
            source: "timeEntries",
            fields: ["projectId"],
            running: false,
            changed: { uses: ["timeEntries.updateForUser"] },
            reconciled: { uses: ["timeEntries.delete"] },
          },
        },
        migrations: [
          ...spec.migrations,
          // The SDK makes the table of the projection before the migrations of the add-on run.
          { version: 2, statements: ["CREATE INDEX of_project ON entries (project_id)"] },
        ],
      },
      suite({
        before: `import { timeEntryFaults, timeEntrySteps } from "@apet97/clockify-addon-sdk/testing";`,
        // Its faults name timeEntries.listForUser and users.list, which only the SDK calls here.
        options: "faults: timeEntryFaults,",
      }).replace("steps: [", "steps: [...timeEntrySteps, "),
    );
    for (const line of [
      "- Projection `projections.entries`: a copy of every time entry, finished entries only, with `projectId`. The SDK keeps it with webhooks and an hourly job.",
      "- Route `actions.refresh`, POST `/actions/refresh`, ADMINS, starts `projections.entries`.",
      "- Lifecycle `lifecycle.installed`, starts `projections.entries`.",
      "- Stored tables: `entries`, `goals`. Uninstall deletes the workspace's rows from each.",
      "- `timeEntries.updateForUser` overwrites a record in Clockify, which can belong to another person. It runs in `projections.entries.changed` (a Clockify event of a time entry).",
      "- `timeEntries.delete` deletes a record in Clockify, which can belong to another person. It runs in `projections.entries.reconciled` (a schedule; each installation; `actions.refresh`, ADMINS).",
      "Steps: a user logs an entry; a user starts a timer; ",
      "; an hour passes; an admin works.",
      "Faults: webhook-lost; webhook-repeat; clockify-429 on timeEntries.listForUser; ",
    ])
      expect(text).toContain(line);
  });

  it("shows the person who approves each rule, step and fault that code makes", async () => {
    const text = await proposed(
      spec,
      `import { defineInvariants, type AddonInvariant } from "@apet97/clockify-addon-sdk/testing";
const check: AddonInvariant["check"] = (world) => world.compared(1, "a goal");
const kept: AddonInvariant = { name: "a goal is kept", description: "Nobody " + "loses a goal.", check };
const full = (list: string): AddonInvariant => ({ name: \`the list of \${list} is complete\`, check });
export const invariants = defineInvariants({
  invariants: [kept],
  settled: [full("goals")],
  removed: ["notes", "rates"].map(full),
  steps: [
    { name: "an admin works", run() {} },
    ...["notes", "rates"].map((kind) => ({ name: \`an admin opens the \${kind}\`, run() {} })),
  ],
  faults: (["users.list", "projects.list"] as const).map((operation) => ({ kind: "clockify-429", operation })),
});
`,
    );
    for (const lines of [
      "After every step:\n\n- a goal is kept: Nobody loses a goal.\n",
      "When no work is pending:\n\n- the list of goals is complete\n",
      "After removal:\n\n- the list of notes is complete\n- the list of rates is complete\n",
      "Steps: an admin works; an admin opens the notes; an admin opens the rates.\n",
      "Faults: clockify-429 on users.list; clockify-429 on projects.list.\n",
    ])
      expect(text).toContain(lines);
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

  it("lists the tables that the migrations leave", async () => {
    const statements = [
      "CREATE TABLE tmp_codes (code TEXT)",
      "DROP TABLE tmp_codes",
      "CREATE TABLE goals_new (id TEXT, workspace_id TEXT NOT NULL, PRIMARY KEY (workspace_id, id))",
      "DROP TABLE goals",
      "ALTER TABLE goals_new RENAME TO goals",
      "CREATE TABLE rates (code TEXT, rate REAL) -- shared, no workspace_id",
      "CREATE TABLE notes (id TEXT, goal TEXT /* a, workspace_id */ DEFAULT ', workspace_id ')",
      "ALTER TABLE notes ADD COLUMN workspace_id TEXT",
      "CREATE TABLE months (id TEXT, space TEXT, UNIQUE (id, space))",
      "ALTER TABLE months RENAME COLUMN space TO workspace_id",
      "CREATE TABLE codes (id TEXT, space TEXT, FOREIGN KEY (space, id) REFERENCES goals (workspace_id, id))",
    ];
    const next = { ...spec, migrations: [...spec.migrations, { version: 2, statements }] };
    const text = await proposed(next);
    expect(text).toContain(
      "- Stored tables: `goals`, `rates`, `notes`, `months`, `codes`. Uninstall deletes the workspace's rows from `goals`, `notes`, `months`.",
    );
    expect(text).toContain("The table `rates` has no `workspace_id` column");
    expect(text).not.toContain("tmp_codes` has");
    // PostgreSQL has no server here, so its statements are read as text. Both ways give the same tables.
    const read = (store: string) =>
      [...storedTables({ ...next, store }, "SELECT 1")].toSorted(([a], [b]) => (a < b ? -1 : 1));
    expect(read("postgres")).toEqual(read("sqlite"));
  });

  it("reads the columns of a table that a query makes, for PostgreSQL as SQLite gives them", () => {
    const base = [
      "CREATE TABLE goals (workspace_id TEXT NOT NULL, id TEXT NOT NULL)",
      "CREATE TABLE rates (code TEXT, rate REAL)",
    ];
    for (const [query, scoped] of [
      ["SELECT * FROM goals", true],
      ["SELECT * FROM goals WHERE id <> ''", true],
      ["SELECT g.* FROM rates r JOIN goals AS g ON g.id = r.code", true],
      ["SELECT r.* FROM rates r JOIN goals AS g ON g.id = r.code", false],
      ["SELECT * FROM rates, goals", true],
      ["SELECT * FROM rates", false],
      ["SELECT workspace_id, count(*) AS n FROM goals GROUP BY workspace_id", true],
      ["SELECT g.id AS workspace_id FROM goals g", true],
      ["SELECT id FROM goals WHERE workspace_id <> ''", false],
      ["SELECT workspace_id AS tenant, id FROM goals", false],
      ["SELECT count(*) AS n FROM goals", false],
      ["SELECT code, (SELECT max(workspace_id) FROM goals) AS one FROM rates", false],
      ["SELECT * FROM (SELECT * FROM goals) g", true],
      ["SELECT * FROM (SELECT id FROM goals) g", false],
      ["WITH g AS (SELECT * FROM goals), r AS (SELECT id FROM g) SELECT * FROM g", true],
      ["WITH g AS (SELECT * FROM goals), r AS (SELECT id FROM g) SELECT * FROM r", false],
      ["SELECT code FROM rates UNION SELECT workspace_id FROM goals", false],
    ] as const) {
      const statements = [...base, `CREATE TABLE made AS ${query}`];
      const read = (store: string) =>
        storedTables({ ...spec, store, migrations: [{ version: 1, statements }] }, "SELECT 1").get(
          "made",
        );
      expect([read("sqlite"), read("postgres")], query).toEqual([scoped, scoped]);
    }
    for (const [statement, scoped] of [
      ["CREATE TABLE made AS TABLE goals", true],
      ["CREATE TABLE made AS (SELECT * FROM goals) WITH NO DATA", true],
      ["CREATE TABLE made WITH (fillfactor = 70) AS SELECT * FROM goals", true],
      ["CREATE TABLE made (LIKE goals INCLUDING ALL)", true],
      ["CREATE TABLE made (tenant, id) AS SELECT * FROM goals", false],
    ] as const) {
      const migrations = [{ version: 1, statements: [...base, statement] }];
      const read = storedTables({ ...spec, store: "postgres", migrations }, "SELECT 1");
      expect(read.get("made"), statement).toBe(scoped);
    }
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
      components: { goals: { type: "sidebar", uses: ["holidays.list"] } },
    };
    const message = await refused(next, suite({ step: 'await world.action("/actions/save");' }));
    for (const part of ["plan: ", "storage: ", "key: ", "E_INVARIANTS_UNKNOWN_PART"])
      expect(message).toContain(part);
    expect(message).toContain("The proposal will also ask: ");
    // There is no package.json before generate, so no script to run.
    expect(message).not.toContain("npm run regenerate");
    const { directory } = await project(next);
    expect(await runWorkflow({ directory })).toMatchObject({ ok: false, stoppedAt: "proposal" });
  });
});
