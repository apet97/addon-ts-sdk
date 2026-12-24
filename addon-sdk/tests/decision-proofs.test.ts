import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { proposeAddon, startAddonRequest } from "create-clockify-addon";
import { testedRule } from "../../create-clockify-addon/src/decision-proofs.mjs";

const repository = resolve(import.meta.dirname, "../..");
const creator = join(repository, "create-clockify-addon/bin/create-clockify-addon.mjs");

async function empty() {
  const directory = await mkdtemp(join(tmpdir(), "proofs-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

const spec = {
  specVersion: 2,
  key: "hours-check",
  name: "Hours check",
  description: "Shows who logged less than expected.",
  runtime: "node",
  store: "sqlite",
  minimalSubscriptionPlan: "ENTERPRISE",
  components: { page: { type: "sidebar", accessLevel: "ADMINS" } },
  jobs: { check: { every: "day", uses: ["timeEntries.listForUser", "users.list"] } },
  decisions: {
    "period.runningTimers": { choice: "skipped", by: "answered" },
    "period.entryTypes": { choice: "work", by: "answered" },
    "people.viewers": { choice: "admins", by: "answered" },
    "people.inactiveUsers": { choice: "included", by: "answered" },
  },
};

const suite = (
  step: string,
) => `import { defineInvariants } from "@apet97/clockify-addon-sdk/testing";
export const invariants = defineInvariants({
  invariants: [{ name: "each person is listed once", check: (world) => world.compared(1, "a person") }],
  steps: [{ name: "somebody saves an entry", run: () => void ${step} }],
});
`;

describe("the answers that nothing tries", { timeout: 300_000 }, () => {
  it("are a risk of the proposal and a line of the command, until the invariants have the record", async () => {
    const directory = await empty();
    await startAddonRequest({ directory, request: "Show who logged too little." });
    await writeFile(join(directory, "addon.spec.json"), JSON.stringify(spec));
    const write = (step: string) =>
      writeFile(join(directory, "workflow/invariants.ts"), suite(step));
    // A comment about a running timer tries nothing.
    await write(`{ end: "2026-01-12T10:00:00Z" /* no running timer, no "BREAK" */ }`);
    const { untested } = await proposeAddon({ directory });
    // Everybody but admins is refused by the kit, and a rule expects people who left without a word about them.
    expect(untested).toEqual([
      { id: "period.runningTimers", choice: "skipped", needs: "an entry that still runs" },
      { id: "period.entryTypes", choice: "work", needs: "a break, a holiday or time off" },
    ]);
    const proposal = await readFile(join(directory, "workflow/PROPOSAL.md"), "utf8");
    expect(proposal.slice(proposal.indexOf("## Risks to review"))).toContain(
      "- No rule and no step of the invariants tries these answers, so an add-on that does something else passes them. `period.runningTimers` (`skipped`) needs an entry that still runs. `period.entryTypes` (`work`) needs a break, a holiday or time off.",
    );
    const { stdout } = spawnSync(process.execPath, [creator, directory, "--workflow", "propose"], {
      encoding: "utf8",
    });
    expect(stdout).toContain(
      "No rule and no step tries period.runningTimers (it needs an entry that still runs), period.entryTypes (it needs a break, a holiday or time off).",
    );

    await write(`[{ end: null }, { type: "BREAK" }]`);
    expect((await proposeAddon({ directory })).untested).toEqual([]);
    expect(await readFile(join(directory, "workflow/PROPOSAL.md"), "utf8")).not.toContain(
      "No rule and no step",
    );
  });

  const field = { id: "limit", name: "Limit", type: "NUMBER", value: 8, accessLevel: "ADMINS" };
  const settings = { kind: "managed", tabs: [{ id: "main", name: "Main", settings: [field] }] };
  /** What the readiness check says about a project whose only test has this code. */
  async function check(id: string, choice: string, code: string, more: object = {}) {
    const directory = await empty();
    await mkdir(join(directory, "tests"));
    await writeFile(join(directory, "tests/page.test.ts"), code);
    // The files that start the add-on try no answer, whatever they hold.
    await writeFile(
      join(directory, "tests/twin.ts"),
      `const timer = { role: "member", end: null };`,
    );
    const [result] = await testedRule(directory, {
      settings,
      decisions: { [id]: { choice, by: "answered", ...more } },
    });
    return result!;
  }

  it.each([
    ["period.timeZone", "user", `{ timeZone: "Asia/Tokyo" }`, `{ timeZone: "UTC" }`],
    ["period.weekStart", "profile", `{ weekStart: "SUNDAY" }`, `{ weekStart: "MONDAY" }`],
    ["period.runningTimers", "counted", `!entry.timeInterval.end`, `setTimer(entry.end)`],
    // One entry of a list has no end, and a helper that saves an entry leaves it out.
    [
      "period.runningTimers",
      "skipped",
      `{ start, end: index === 5 ? null : new Date(stop).toISOString() }`,
      `interface Entry { readonly start: string; readonly end?: string | null; }`,
    ],
    [
      "period.runningTimers",
      "skipped",
      `{ start, ...(end && { end: new Date(end).toISOString() }) }`,
      `{ start, end: index ? stop : later, note: null }`,
    ],
    ["period.entryTypes", "chosen", `{ type: "TIME_OFF" }`, `{ type: "REGULAR" }`],
    ["period.rounding", "clockify", `{ round: "UP" }`, `Math.round(hours)`],
    ["period.billable", "billable-only", `{ billable: index !== 4 }`, `{ billable: true }`],
    ["people.viewers", "own", `call("/list", { role: "member" })`, `call("/list")`],
    // The access level of a page refuses a member too, so only an admin shows who may see it.
    [
      "people.viewers",
      "owner",
      `call("/list", { role: "admin" })`,
      `call("/list", { role: "member" })`,
    ],
    ["people.inactiveUsers", "active-only", `{ status: "INACTIVE" }`, `{ status: "ACTIVE" }`],
    ["money.amount", "cost", `{ costRate: 30 }`, `{ hours: 30 }`],
    ["money.currency", "each", `["USD", "EUR"]`, `["USD", "PUT"]`],
    ["money.rateSince", "from-date", `{ amount, since: "2026-01-16" }`, `{ amount: 6000 }`],
    // The word in the title of a test is no rate.
    [
      "money.rateSince",
      "from-date",
      `{ "since": "2026-01-16" }`,
      `test("a row changed since the import is reported", () => save({ amount: 6000 }))`,
    ],
    // Without `since` Clockify changes the whole day of the change, and no time before that day.
    ["money.rateSince", "from-now", `{ amount, since: now }`, `{ amount: 6000 }`],
    ["money.rateSince", "always", `{ amount, since: "2000-01-01" }`, `{ amount: 6000 }`],
    ["limits.budget", "as-set", `{ includeExpenses: true }`, `{ estimate: 100000 }`],
    ["settings.zero", "off", `save({ limit: 0 })`, `save({ limit: 0.5 }, rows[0])`],
    ["settings.zero", "value", `random.pick([2, 0])`, `new Date(2026, 0, 1)`],
    ["records.archivedProjects", "active-only", `{ archived: true }`, `{ name: "Website" }`],
    ["records.deletedEntries", "keep", `send("DELETE", path)`, `send("PUT", path)`],
    [
      "delivery.freeDays",
      "working-days",
      `{ id, workingDays: ["MONDAY"] }`,
      `{ id, weekStart: "MONDAY" }`,
    ],
    ["delivery.lostAnswer", "leave", `answerNext("no-answer")`, `{ kind: "webhook-lost" }`],
  ])("knows a test of %s (%s)", async (id, choice, tries, does) => {
    expect(await check(id, choice, tries)).toMatchObject({
      id: "decisions.tested",
      status: "pass",
    });
    const { status, message } = await check(id, choice, does);
    expect(status).toBe("warn");
    expect(message).toMatch(
      new RegExp(
        `^No rule, step or test tries this answer, .* \`${id}\` \\(\`${choice}\`\\) needs `,
      ),
    );
    // A test can say which decision it tries.
    expect(await check(id, choice, `test("${id}: ${choice}", run); ${does}`)).toMatchObject({
      status: "pass",
    });
    // An open question has no answer yet.
    expect(await check(id, choice, does, { by: "open" })).toMatchObject({ status: "pass" });
  });

  it("does not ask for a record that a rule expects without a word about it", async () => {
    for (const [id, choice] of [
      ["period.timeZone", "instants"],
      ["period.weekStart", "no-weeks"],
      ["period.entryTypes", "all"],
      ["period.rounding", "exact"],
      ["period.billable", "all"],
      ["people.viewers", "admins"],
      ["people.covered", "managed"],
      ["people.inactiveUsers", "included"],
      ["money.currency", "none"],
      ["limits.budget", "own"],
      ["records.archivedProjects", "included"],
    ] as const)
      expect((await check(id, choice, "run();")).status, id).toBe("pass");
  });

  const examples = readdirSync(join(repository, "examples")).filter((name) =>
    existsSync(join(repository, "examples", name, "addon.spec.json")),
  );
  it.each(examples)(
    "does not name an answer of the example %s, whose tests try each",
    async (name) => {
      const directory = join(repository, "examples", name);
      const text = await readFile(join(directory, "addon.spec.json"), "utf8");
      const [result] = await testedRule(directory, JSON.parse(text));
      expect(result).toMatchObject({ status: "pass" });
    },
  );
});
