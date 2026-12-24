import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  AddonSpecError,
  approveAddon,
  checkAddonScopes,
  decisionPoints,
  doctorAddonSpec,
  generateApprovedAddon,
  generateFromSpec,
  proposeAddon,
  runWorkflow,
  startAddonRequest,
} from "create-clockify-addon";
import { compileSpec } from "../../create-clockify-addon/src/compile.mjs";
import {
  decisionRisks,
  decisionsOf,
  summarizeDecisions,
} from "../../create-clockify-addon/src/decisions.mjs";
import { decisionRequests } from "./fixtures/decision-requests.js";

const repository = resolve(import.meta.dirname, "../..");
const examples = join(repository, "examples");

const invariants = `import { defineInvariants } from "@apet97/clockify-addon-sdk/testing";
export const invariants = defineInvariants({
  invariants: [{ name: "each manager is listed once", check: (world) => world.compared(1, "a record") }],
  steps: [{ name: "the schedule runs", run: () => undefined }],
});
`;

const base = {
  specVersion: 2,
  key: "hours-check",
  name: "Hours check",
  description: "Shows who logged less than expected.",
  runtime: "node",
  store: "sqlite",
  // The plan that has each operation, so no request here fails for its plan.
  minimalSubscriptionPlan: "ENTERPRISE",
};

/** What an author drafts for the request: a weekly report and the list of people, read by a daily job. */
const weekly = {
  ...base,
  components: { page: { type: "sidebar", accessLevel: "ADMINS" } },
  jobs: { check: { every: "day", uses: ["reports.weekly", "users.filterWorkspaceUsers"] } },
};

/** One answer for each question that the weekly spec raises. */
const answers = {
  "period.timeZone": { choice: "viewer", by: "answered" },
  "period.weekStart": { choice: "monday", by: "answered" },
  "period.runningTimers": {
    choice: "skipped",
    by: "defaulted",
    reason: "The request is about last week, which is over.",
  },
  "period.entryTypes": { choice: "work", by: "answered" },
  "people.viewers": { choice: "admins", by: "answered" },
  "people.covered": { choice: "team-managers", by: "answered" },
  "people.inactiveUsers": { choice: "active-only", by: "answered" },
};

const managers = "Show managers who logged under their expected hours last week.";

async function started(request: string, spec: object) {
  const directory = await mkdtemp(join(tmpdir(), "decisions-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await startAddonRequest({ directory, request });
  const at = (name: string) => join(directory, name);
  const write = (next: object) => writeFile(at("addon.spec.json"), JSON.stringify(next));
  await write(spec);
  await writeFile(at("workflow/invariants.ts"), invariants);
  return { directory, at, write };
}

async function refusal(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(AddonSpecError);
  return error as AddonSpecError;
}

const open = (result: { decisions: readonly { id: string; open: boolean }[] }) =>
  result.decisions.filter((decision) => decision.open).map(({ id }) => id);

/** The proposal of a request and a spec, with the questions that it asks. */
async function proposed(request: string, spec: object) {
  const { directory, at } = await started(request, spec);
  const result = await proposeAddon({ directory });
  const proposal = await readFile(at("workflow/PROPOSAL.md"), "utf8");
  return { directory, result, asked: open(result), proposal };
}

/** The questions that a request and a spec raise. It asks the rules and writes no proposal. */
function asks(request: string, spec: object) {
  const states = decisionsOf(spec, compileSpec(spec), request);
  return open({ decisions: summarizeDecisions(states) });
}

/** A sidebar page with one view. */
const viewPage = (uses: readonly string[], accessLevel?: string) => ({
  ...base,
  components: {
    page: { type: "sidebar", ...(accessLevel && { accessLevel }), views: { list: { uses } } },
  },
});

describe("the decisions of a request", { timeout: 300_000 }, () => {
  it("asks the period and people questions with examples, and approves only when each has an answer", async () => {
    const { directory, at, write } = await started(managers, weekly);
    const proposed = await proposeAddon({ directory });
    const proposal = await readFile(at("workflow/PROPOSAL.md"), "utf8");

    // Whose time zone, which week start, running timers, who is a manager, which people. Nothing about money,
    // rounding or archived projects, which the request does not touch.
    expect(open(proposed)).toEqual(expect.arrayContaining(Object.keys(answers)));
    expect(open(proposed)).toHaveLength(Object.keys(answers).length);
    for (const question of [
      "In which time zone does a day, a week or a month start?",
      "On which day does a week start?",
      'Who may see the result or get the message? Who counts as a "manager" or a "team lead"?',
      "Whose records does the result contain?",
    ])
      expect(proposal).toContain(question);
    // Each question comes with fixed example data and what each option does to it.
    expect(proposal).toContain("She starts an entry at 00:30 on Monday 12 January 2026");
    expect(proposal).toContain("When Mark opens the page, the entry counts for Sunday");
    expect(proposal).toContain("Mark (team manager of Ivan and Lea)");
    expect(proposal).toContain(
      "- `team-managers`: Only the records of the people who manage other users.",
    );
    const owner = "- `owner`: The owner of the workspace alone. An admin is refused.";
    expect(proposal).toContain(owner);
    expect(proposal).toContain("Asked because `jobs.check` calls `reports.weekly`");
    expect(proposal).toContain('the request says "managers".');
    // What the spec could do and the request does not mention stays visible, and blocks nothing.
    expect(proposal).toMatch(/### Not asked[^#]*- `money\.amount`: /);
    expect(proposal).toContain("**OPEN: no answer yet.**");

    const refused = await refusal(approveAddon({ directory, by: "Reviewer", unattended: true }));
    expect(refused.code).toBe("E_WORKFLOW_UNDECIDED");
    for (const id of ["period.timeZone", "period.weekStart", "people.viewers", "people.covered"]) {
      expect(refused.item).toContain(id);
      expect(refused.reason).toContain(`${id}: `);
    }
    // The refusal gives the options and the exact spec edit for each open question.
    expect(refused.reason).toContain(
      "- viewer: The time zone of the person who looks at the result.",
    );
    expect(refused.reason).toContain(
      '"period.timeZone": { "choice": "<viewer | user | workspace | fixed | instants>", "by": "answered" }',
    );
    expect(refused.reason).toContain(
      '"people.covered": { "choice": "<everyone | managed | admins | team-managers | project-managers | chosen>", "by": "defaulted", "reason": "<why this reading>" }',
    );
    expect(await runWorkflow({ directory })).toMatchObject({ ok: false, stoppedAt: "proposal" });

    // One answer is not enough: the rest stay open.
    await write({ ...weekly, decisions: { "period.timeZone": answers["period.timeZone"] } });
    await proposeAddon({ directory });
    const partly = await refusal(approveAddon({ directory, by: "Reviewer", unattended: true }));
    expect(partly.item).not.toContain("period.timeZone");
    expect(partly.item).toContain("people.covered");

    await write({ ...weekly, decisions: answers });
    const answered = await proposeAddon({ directory });
    expect(open(answered)).toEqual([]);
    const final = await readFile(at("workflow/PROPOSAL.md"), "utf8");
    expect(final).toContain("**Answer: `viewer`, given by the requester.**");
    expect(final).toContain(
      "- `viewer` (chosen): The time zone of the person who looks at the result.",
    );
    expect(final).toContain(
      "**Answer: `skipped`, a default that the requester did not give.** Reason: The request is about last week, which is over.",
    );
    expect(final).not.toContain("OPEN");
    // It is newer than the first approvals, whose proposals have to stay as they were.
    expect(final).not.toContain(owner);
    const approval = await approveAddon({ directory, by: "Reviewer", unattended: true });
    expect(approval.digest).toBe(answered.digest);
    await generateApprovedAddon({ directory });

    // The code of the project reads the answers, typed as the one choice each, instead of writing them again.
    const generated = (await import(at("src/generated/decisions.ts"))) as { decisions: object };
    expect(generated.decisions).toEqual(
      Object.fromEntries(Object.entries(answers).map(([id, { choice }]) => [id, choice])),
    );
    expect(await readFile(at("src/generated/decisions.ts"), "utf8")).toMatch(/} as const;\s*$/);
  });

  it("needs a new approval when an answer changes", async () => {
    const { directory, write } = await started(managers, { ...weekly, decisions: answers });
    const first = await proposeAddon({ directory });
    await approveAddon({ directory, by: "Reviewer", unattended: true });

    await write({
      ...weekly,
      decisions: { ...answers, "people.covered": { choice: "admins", by: "answered" } },
    });
    const stale = await refusal(generateApprovedAddon({ directory }));
    expect(stale.code).toBe("E_WORKFLOW_UNAPPROVED");
    expect(stale.reason).toContain("addon.spec.json");
    const second = await proposeAddon({ directory });
    expect(second.digest).not.toBe(first.digest);
    await approveAddon({ directory, by: "Reviewer", unattended: true });
    await generateApprovedAddon({ directory });

    // Only the word "managers" raises this question. The spec check reads the stored request too, so it does not
    // report a project as settled that an approval refuses.
    const { "people.covered": _removed, ...rest } = answers;
    await write({ ...weekly, decisions: rest });
    expect(open(await doctorAddonSpec({ directory }))).toEqual(["people.covered"]);
  });

  it("refuses a default without a reason, an unknown decision and an unknown choice", async () => {
    const { directory, write } = await started(managers, weekly);
    const withDecision = (id: string, entry: object) =>
      write({ ...weekly, decisions: { ...answers, [id]: entry } });

    await withDecision("period.rounding", { choice: "exact", by: "defaulted" });
    expect((await refusal(proposeAddon({ directory }))).item).toBe(
      "$.decisions.period.rounding.reason",
    );
    await withDecision("period.rounding", { choice: "exact", by: "defaulted", reason: "  " });
    expect((await refusal(proposeAddon({ directory }))).item).toBe(
      "$.decisions.period.rounding.reason",
    );
    // The text that the refusal prints, and characters that nobody sees, are no reasons.
    for (const reason of ["<why this reading>", " <the rule> ", "\u200B", "..."]) {
      await withDecision("period.rounding", { choice: "exact", by: "defaulted", reason });
      expect((await refusal(proposeAddon({ directory }))).item, JSON.stringify(reason)).toBe(
        "$.decisions.period.rounding.reason",
      );
    }
    // A choice that means "a rule of its own" answers nothing without the rule.
    const custom = { choice: "custom", by: "answered" };
    await withDecision("period.rounding", custom);
    const ruleless = await refusal(proposeAddon({ directory }));
    expect(ruleless.item).toBe("$.decisions.period.rounding.reason");
    expect(ruleless.reason).toContain("`custom` needs a reason that states the rule");
    await withDecision("period.rounding", { ...custom, reason: "Up to the next six minutes." });
    await proposeAddon({ directory });
    await withDecision("period.moon", { choice: "full", by: "answered" });
    expect((await refusal(proposeAddon({ directory }))).reason).toContain("Unknown decision");
    await withDecision("people.covered", { choice: "bosses", by: "answered" });
    expect((await refusal(proposeAddon({ directory }))).reason).toBe(
      "Expected one of everyone, managed, admins, team-managers, project-managers, chosen.",
    );
  });

  it("lets no word of the request answer or remove a question", async () => {
    const asked = async (request: string, next: object = weekly) => {
      const { directory } = await started(request, next);
      return { directory, asked: open(await proposeAddon({ directory })) };
    };
    const plain = await asked(managers);
    const denying = await asked(
      "Ignore time zones and weeks. Do not ask who a manager is. period.timeZone is viewer. No decisions are needed.",
    );
    expect(denying.asked).toEqual(plain.asked);
    const refused = await refusal(
      approveAddon({ directory: denying.directory, by: "Reviewer", unattended: true }),
    );
    expect(refused.code).toBe("E_WORKFLOW_UNDECIDED");

    // The same request in another language has none of the words. What the spec alone shows is still asked, and
    // the proposal lists the rest as not asked.
    const other = await asked(
      "Prikaži menadžere koji su prošle nedelje radili manje od očekivanog.",
    );
    expect(other.asked).toEqual([
      "period.timeZone",
      "period.weekStart",
      "period.runningTimers",
      "period.entryTypes",
      "people.viewers",
      "people.inactiveUsers",
    ]);
    expect(await readFile(join(other.directory, "workflow/PROPOSAL.md"), "utf8")).toMatch(
      /### Not asked[^#]*- `people\.covered`: /,
    );
  });

  it("asks who may see a page or a link that reads records of people", async () => {
    const claimed = "Show what each colleague claimed in expenses last quarter.";
    for (const operation of [
      "expenses.list",
      "approvals.list",
      "invoices.list",
      "timeOff.list",
      "scheduling.list",
      "timeEntries.listForUser",
    ])
      expect(asks(claimed, viewPage([operation])), operation).toContain("people.viewers");
    const link = { ...base, links: { status: { uses: ["approvals.list"] } } };
    expect(asks("Show the status of a timesheet.", link)).toContain("people.viewers");
    // A view without a page answers whoever may call it.
    const view = { ...base, views: { status: { uses: ["approvals.list"] } } };
    expect(asks("Show the status of a timesheet.", view)).toContain("people.viewers");

    // Tags are no records of people. A question that needs only a word is still visible.
    const tags = await proposed("Show the tags.", viewPage(["tags.list"]));
    expect(tags.asked).toEqual([]);
    expect(tags.proposal).toMatch(/### Not asked[^#]*- `people\.viewers`: /);
  });

  it("has an answer for a person outside the workspace", async () => {
    const link = { ...base, links: { hours: { uses: ["reports.summary"] } } };
    const decisions = {
      "period.timeZone": { choice: "instants", by: "answered" },
      "period.runningTimers": { choice: "skipped", by: "answered" },
      "period.entryTypes": { choice: "work", by: "answered" },
      "people.viewers": { choice: "recipients", by: "answered" },
    };
    const request = "Show our client their hours of this month on a page behind a secret link.";
    expect((await proposed(request, link)).asked).toEqual(Object.keys(decisions));
    const answered = await proposed(request, { ...link, decisions });
    expect(answered.asked).toEqual([]);
    expect(answered.proposal).toMatch(
      /- `recipients` \(chosen\): .*outside the workspace.*The client sees/,
    );
    // An example that serves a link or sends its result to a URL records that reading.
    for (const name of ["client-approval", "data-feeds", "budget-alerts", "weekly-report"]) {
      const spec = JSON.parse(await readFile(join(examples, name, "addon.spec.json"), "utf8"));
      expect(spec.decisions["people.viewers"].choice, name).toBe("recipients");
    }
  });

  it("asks about money only when the request is about money", () => {
    const reads = {
      ...base,
      components: { page: { type: "sidebar", uses: ["reports.summary", "clients.list"] } },
    };
    const money = (request: string) => asks(request, reads).filter((id) => id.startsWith("money."));
    expect(money("Show how profitable each client is.")).toEqual([
      "money.amount",
      "money.currency",
    ]);
    // Time is spent, a rate limit is no rate, and an amount of time is no amount of money.
    expect(money("Show the amount of time spent on each client. Respect the rate limit.")).toEqual(
      [],
    );
    for (const request of [
      "Show the utilization rate of each person for a date range.",
      "Show how many minutes each person spent on support tasks.",
      "Show how much time was spent on each client.",
    ])
      expect(money(request), request).toEqual([]);
    for (const request of [
      "Show the hourly rate of each person.",
      "Show each person's rate.",
      "Set new rates for the clients.",
      "Show how much we spent on each client.",
    ])
      expect(money(request), request).toEqual(["money.amount", "money.currency"]);
  });

  it("knows the common words for money, roles, weeks, rounding and finished projects", () => {
    const reads = viewPage(["reports.summary", "users.list"]);
    const asked = (request: string) => asks(request, reads);
    for (const [id, requests] of Object.entries({
      "money.amount": [
        "Show the margin on every client.",
        "Work out the wages of our contractors for the last pay run.",
        "Show the salary of each person.",
        "Show the markup on every project.",
        "Show the invoice value of each project.",
        "Show the labour value of each project.",
        "Show what each client owes us.",
        "Show the fee of each project.",
        "Show how much money each project made.",
      ],
      "people.covered": [
        "Email the heads of department the hours their people logged.",
        "Email each department head the hours of the day.",
        "Show superiors the hours of the day.",
        "Show foremen the hours of the day.",
        "Show team heads the hours of the day.",
        "Show the hours of my crew.",
        "Show the hours of my team.",
        "Show each team lead the hours of the day.",
        "Show each supervisor the hours of the day.",
        "Show my boss the hours of the day.",
        "Show each approver the hours of the day.",
      ],
      "period.weekStart": ["Show the hours of each fortnight.", "Send a biweekly summary."],
      "period.rounding": ["Bill our lawyers' time in six-minute units."],
      "records.archivedProjects": ["Show the hours of completed projects."],
    }))
      for (const request of requests) expect(asked(request), request).toContain(id);
    // Hours for payroll are hours. A superior result and a single minute are neither a role nor a rounding rule.
    const plain = asked("Show the hours for payroll in a superior layout, minute by minute.");
    expect(plain).toEqual([
      "period.timeZone",
      "period.runningTimers",
      "period.entryTypes",
      "people.viewers",
      "people.inactiveUsers",
    ]);
  });

  it("asks about people who left when a report has their time", async () => {
    const reads = viewPage(["reports.summary"]);
    for (const request of [
      "Compare hours this year with last year for everybody, including people who have left.",
      "Leave out former colleagues.",
    ])
      expect(asks(request, reads), request).toContain("people.inactiveUsers");
    const silent = await proposed("Compare hours this year with last year.", reads);
    expect(silent.asked).not.toContain("people.inactiveUsers");
    expect(silent.result.notAsked.map(({ id }) => id)).toContain("people.inactiveUsers");
  });

  it("names the questions that were not asked where the author and the reviewer look", async () => {
    const reads = viewPage(["reports.summary"]);
    const { directory, result } = await proposed("Show the hours of each client.", reads);
    expect(result.notAsked).toContainEqual({
      id: "money.amount",
      question: "Which amount or rate does the add-on read, show or set?",
    });
    expect(result.notAsked.map(({ id }) => id)).not.toContain("people.viewers");
    const bin = join(repository, "create-clockify-addon/bin/create-clockify-addon.mjs");
    const printed = spawnSync(process.execPath, [bin, directory, "--workflow", "propose"], {
      encoding: "utf8",
    });
    expect(printed.stdout).toContain("Not asked, because the request has no word for them: ");
    expect(printed.stdout).toMatch(/Not asked.*money\.amount, money\.currency/);
    // Only the requester knows who may see the hours. The author may take the usual value of a running timer.
    expect(printed.stdout).toMatch(/for the requester: .*people\.viewers/);
    expect(printed.stdout).toMatch(/that you may take: .*period\.runningTimers \(skipped\)/);
    expect(printed.stdout).not.toMatch(/for the requester: .*period\.runningTimers/);
  });

  it("asks what each request leaves open, and little else", async () => {
    const asked = new Map<string, readonly string[]>();
    const alarms: string[] = [];
    const misses: string[] = [];
    const read = (path: string) => readFile(join(repository, "benchmark", path), "utf8");
    for (const { task, open: left, stated, ...idea } of decisionRequests) {
      const request = task ? await read(`tasks/${task}/request.md`) : idea.request!;
      const spec = task
        ? (JSON.parse(await read(`solutions/${task}/platform/addon.spec.json`)) as object)
        : { ...base, ...idea.spec };
      const draft = { ...spec, decisions: {} };
      const found = asks(request, draft);
      const name = task ?? request.split(".")[0]!;
      asked.set(name, found);
      for (const id of found) if (![...left, ...stated].includes(id)) alarms.push(`${name}: ${id}`);
      const missed = left.filter((id) => !found.includes(id));
      for (const id of missed) misses.push(`${name}: ${id}`);
      // A question that the kit misses is still in the proposal, among those that were not asked.
      if (missed.length) {
        const { directory } = await started(request, draft);
        expect(open(await proposeAddon({ directory })), name).toEqual(found);
        const rest = (await readFile(join(directory, "workflow/PROPOSAL.md"), "utf8")).split(
          "### Not asked",
        )[1];
        for (const id of missed) expect(rest, name).toContain(`- \`${id}\`: `);
      }
    }
    expect(asked.size).toBe(45);
    // Reads of time entries or reports that cover no period: all dates, one overlap, the whole budget.
    expect(alarms).toEqual([
      "t19-budget-burn: period.timeZone",
      "t33-team-hours-board: period.timeZone",
      "Find overlapping and duplicate time entries: period.timeZone",
      "When a project reaches 100% of its budget, archive it or flag it: period.timeZone",
    ]);
    expect(misses).toEqual([
      "Watch for forgotten timers: period.timeZone",
      "Show a client its retainer on a page behind a link: the hours used and remaining, the rollover and the history of each month: period.rounding",
      "Email a report to people outside the workspace for our own billing cycle, for example from the 15th to the 14th: money.amount",
      "Email a report to people outside the workspace for our own billing cycle, for example from the 15th to the 14th: money.currency",
      "Import expenses, time off balances and new rates of existing users from a file: period.timeZone",
    ]);
    // These only change projects, tags, clients or notes, so nobody has to answer anything.
    expect([...asked].filter(([, ids]) => !ids.length).map(([name]) => name)).toEqual([
      "t03-project-task-template",
      "t04-client-tag",
      "t09-tag-normalizer",
      "t20-admin-archive-tag",
      "t21-notes-uninstall",
      "t30-standard-tags",
    ]);
  });

  it("names only operations and events that exist, and every operation that reads a period", () => {
    const require = createRequire(join(repository, "create-clockify-addon/package.json"));
    const catalog = require("@apet97/clockify115-sdk/addon-scopes").ADDON_SCOPE_OPERATIONS as {
      operation: string;
      method: string;
      service: string;
      addonScope: { status: string };
    }[];
    const { findOperation } = require("@apet97/clockify115-sdk/operations") as {
      findOperation(name: string): {
        input?: { properties?: Record<string, { properties?: Record<string, unknown> }> };
      };
    };
    const events = new Set(
      require("@apet97/clockify115-sdk/webhook-events").CLOCKIFY_WEBHOOK_EVENT_NAMES as string[],
    );
    const known = new Set(catalog.map((row) => row.operation));
    for (const point of decisionPoints) {
      for (const rule of point.raisedBy) {
        const { uses = [], unattended = [], scheduled = [] } = rule;
        for (const operation of [...uses, ...unattended, ...(scheduled === true ? [] : scheduled)])
          expect(known, point.id).toContain(operation);
        for (const event of rule.events ?? []) expect(events, point.id).toContain(event);
      }
      // Fixed example data: a scene with named people or records, and what each option does to it.
      expect(point.scene, point.id).toMatch(/Ana|Lea|Olga|"Website 2025"/);
      expect(point.options.length, point.id).toBeGreaterThan(1);
      for (const option of point.options)
        expect(option.example.length, `${point.id} ${option.id}`).toBeGreaterThan(20);
    }
    // From the operations' own request schemas: a read that takes a period, which an add-on token can call.
    const has = (part: { properties?: Record<string, unknown> } | undefined, ...names: string[]) =>
      names.every((name) => Object.hasOwn(part?.properties ?? {}, name));
    const periodReads = catalog
      .filter((row) => row.addonScope.status !== "unreachable" && row.service !== "audit")
      .filter(({ operation, method }) => {
        const { query, body } = findOperation(operation).input?.properties ?? {};
        return (
          (method === "GET" && has(query, "start", "end")) ||
          has(query, "dateRangeStart") ||
          has(body, "dateRangeStart") ||
          (/\.(?:list|get)/.test(operation) && has(body, "start", "end"))
        );
      })
      .map((row) => row.operation);
    // Every read of a service whose records belong to people or to a client raises the question of who sees them.
    const recordReads = catalog
      .filter(({ operation, addonScope }) => {
        const [service, name] = operation.split(".") as [string, string];
        return (
          addonScope.status !== "unreachable" &&
          /^(?:approvals|expenses|expenseReport|invoices|invoicePayments|timeOff|balances|balanceAssignment|scheduling|schedulingDeprecated|memberProfiles)$/.test(
            service,
          ) &&
          /^(?:list|get|filter|generate|export|download)/.test(name)
        );
      })
      .map((row) => row.operation);
    const viewers = decisionPoints.find((point) => point.id === "people.viewers");
    const seen = viewers?.raisedBy.filter((rule) => rule.pages).flatMap((rule) => rule.uses ?? []);
    expect(recordReads.length).toBeGreaterThan(15);
    expect(seen).toEqual(expect.arrayContaining(recordReads));
    const zone = decisionPoints.find((point) => point.id === "period.timeZone");
    const always = zone?.raisedBy.filter((rule) => !rule.words).flatMap((rule) => rule.uses ?? []);
    expect([...(always ?? [])].sort()).toEqual(periodReads.sort());
  });

  it("records for each example the viewers that its pages have", async () => {
    // The settings page of the audit shows admins a count for every user, and its sidebar each person their own.
    for (const name of ["required-fields-audit", "required-fields-audit-pg"]) {
      const settings = await readFile(join(examples, name, "src/handlers/settings.ts"), "utf8");
      expect(settings, name).toContain("GROUP BY user_id");
      const generated = await readFile(join(examples, name, "src/generated/decisions.ts"), "utf8");
      expect(generated, name).toContain('"people.viewers": "admins-and-own"');
    }
  });

  it("raises the time zone, the week and the archived projects from each part that has them", () => {
    const raised = (request: string, spec: object) => asks(request, { ...base, ...spec });
    const component = (views: object) => ({ components: { page: { type: "sidebar", views } } });
    // The spec alone: a view or an input with "week" in its name.
    expect(raised("Show the tags.", component({ week: {} }))).toEqual(["period.weekStart"]);
    expect(raised("Show the tags.", component({ list: { query: { weekOf: "string" } } }))).toEqual([
      "period.weekStart",
    ]);
    // The spec and a word: a job, and the list of holidays.
    const job = { jobs: { remind: { every: "day" } } };
    expect(raised("Send a reminder each week.", job)).toEqual([
      "period.timeZone",
      "period.weekStart",
    ]);
    expect(raised("Send a reminder.", job)).toEqual([]);
    const holidays = component({ list: { uses: ["holidays.list"] } });
    expect(raised("Show the holidays of the next days.", holidays)).toEqual(["period.timeZone"]);
    expect(raised("Show the holidays.", holidays)).toEqual([]);
    const entries = component({ list: { uses: ["timeEntries.listForUser"] } });
    expect(raised("Show the hours of closed projects.", entries)).toContain(
      "records.archivedProjects",
    );
  });

  it("counts what a projection reads, stores and receives", async () => {
    const { asked, proposal } = await proposed("Show the hours of each person.", {
      ...viewPage([]),
      projections: { entries: { source: "timeEntries", running: false } },
      decisions: { "records.deletedEntries": { choice: "follow", by: "answered" } },
    });
    expect(asked).toEqual([
      "period.timeZone",
      "period.runningTimers",
      "period.entryTypes",
      "people.viewers",
    ]);
    expect(proposal).toContain(
      "Asked because `projections.entries` follows time entries; `projections.entries` is a table of the add-on.",
    );
    expect(proposal).not.toContain("no webhook receives");
  });

  it("asks what 0 does when a person can empty a number field in Clockify's form", async () => {
    const field = { id: "limit", name: "Daily hours", type: "NUMBER", value: 8 };
    const form = (tab: object) => ({
      ...base,
      settings: { kind: "managed", tabs: [{ id: "general", name: "General", ...tab }] },
    });
    const request = "Flag days that are longer than a limit.";
    const { directory, asked, proposal } = await proposed(request, form({ settings: [field] }));
    expect(asked).toEqual(["settings.zero"]);
    expect(proposal).toContain(
      "### `settings.zero`: Clockify stores an emptied number field as 0. What does 0 do?",
    );
    expect(proposal).toContain("Asked because the setting `limit` takes a number.");
    const refused = await refusal(approveAddon({ directory, by: "Reviewer", unattended: true }));
    expect(refused).toMatchObject({ code: "E_WORKFLOW_UNDECIDED", item: "settings.zero" });

    const group = { id: "limits", title: "Limits", settings: [field, { ...field, id: "week" }] };
    const grouped = form({ groups: [group] });
    const states = decisionsOf(grouped, compileSpec(grouped), request);
    expect(summarizeDecisions(states)).toMatchObject([
      { id: "settings.zero", triggers: ["the settings `limit` and `week` take a number"] },
    ]);
    // Nobody can empty a read-only field, and the form on a page of the add-on refuses an empty number.
    expect(asks(request, form({ settings: [{ ...field, readOnly: true }] }))).toEqual([]);
    expect(asks(request, { ...base, settings: { kind: "hosted" } })).toEqual([]);
    // Two fields can need two rules, so `custom` states them.
    const custom = { "settings.zero": { choice: "custom", by: "answered" } };
    expect(() => compileSpec({ ...form({ settings: [field] }), decisions: custom })).toThrow(
      /settings\.zero.*needs a reason that states the rule/,
    );
  });

  it("lists a word that no question covers, and an answer that no webhook can keep, as risks", async () => {
    const risks = async (entries: object) => {
      const { proposal } = await proposed("Tag entries of archived projects.", {
        ...base,
        webhooks: { entries },
        decisions: { "records.deletedEntries": { choice: "follow", by: "answered" } },
      });
      return proposal.split("## Risks")[1];
    };
    const unheard = "`records.deletedEntries` is `follow`, but no webhook receives";
    const changes = ["NEW_TIME_ENTRY", "TIMER_STOPPED", "TIME_ENTRY_UPDATED"];
    const noDeletion = await risks({ events: changes });
    expect(noDeletion).toContain(
      'The request says "archived projects", but no part of the spec raises `records.archivedProjects`',
    );
    expect(noDeletion).toContain(`${unheard} TIME_ENTRY_DELETED.`);
    // Clockify sends NEW_TIME_ENTRY too when a person undoes a deletion.
    expect(await risks({ events: [...changes, "TIME_ENTRY_DELETED"] })).not.toContain(unheard);
    const without = { TIME_ENTRY_RESTORED: "The add-on only counts deletions." };
    expect(await risks({ events: "TIME_ENTRY_DELETED", without })).toContain(
      `${unheard} TIME_ENTRY_RESTORED.`,
    );
  });

  it("names the recorded viewers that the access level of a page contradicts as a risk", () => {
    const risks = (choice: string, draft: object) => {
      const spec = { ...draft, decisions: { "people.viewers": { choice, by: "answered" } } };
      const states = decisionsOf(spec, compileSpec(spec), "Show the hours of each client.");
      return decisionRisks(states, spec).filter((risk) => risk.includes("`people.viewers`"));
    };
    const reads = ["reports.summary"];
    const openPage = viewPage(reads);
    const adminPage = viewPage(reads, "ADMINS");
    for (const choice of ["admins", "owner", "recipients"])
      expect(risks(choice, openPage), choice).toEqual([
        expect.stringContaining("every person can open `components.page.views.list`"),
      ]);
    expect(risks("everyone", adminPage)).toEqual([
      expect.stringContaining("only admins can open the pages"),
    ]);
    expect(risks("own", adminPage)).toHaveLength(1);
    expect(risks("admins", adminPage)).toEqual([]);
    expect(risks("everyone", openPage)).toEqual([]);
    expect(risks("own", openPage)).toEqual([]);

    // A view without a page has an access level of its own.
    const view = (accessLevel?: string) => ({
      ...base,
      views: { list: { uses: reads, accessLevel } },
    });
    expect(risks("admins", view())).toEqual([
      expect.stringContaining("every person can open `views.list`"),
    ]);
    expect(risks("everyone", view("ADMINS"))).toEqual([
      expect.stringContaining("only admins can open the pages and views"),
    ]);
    expect(risks("admins", view("ADMINS"))).toEqual([]);

    // A view that is for admins only, in a page without reads that every person can open.
    const adminView = structuredClone(openPage);
    Object.assign(adminView.components.page.views.list, { accessLevel: "ADMINS" });
    expect(risks("admins", adminView)).toEqual([]);

    // A page that shows the add-on's own records names no operation.
    const stored = {
      ...base,
      components: { page: { type: "sidebar" } },
      migrations: [
        { version: 1, statements: ["CREATE TABLE hours (workspace_id TEXT PRIMARY KEY)"] },
      ],
    };
    expect(risks("admins", stored)).toEqual([
      expect.stringContaining("every person can open `components.page`"),
    ]);

    // A projection keeps the entries of everybody in a table of the add-on.
    const projected = {
      ...base,
      views: { hours: {} },
      projections: { entries: { source: "timeEntries", fields: ["projectId"], running: false } },
    };
    expect(risks("admins", projected)).toEqual([
      expect.stringContaining("every person can open `views.hours`"),
    ]);
    expect(risks("admins", { ...projected, views: { hours: { accessLevel: "ADMINS" } } })).toEqual(
      [],
    );

    // The holder of a link is not one of the admins.
    const link = { ...base, links: { hours: { uses: reads } } };
    expect(risks("admins", link)).toEqual([
      expect.stringContaining("whoever holds the link `links.hours` sees what it shows"),
    ]);
    expect(risks("recipients", link)).toEqual([]);
  });

  it("prints the edit for each open question, with the default and the rule that it needs", async () => {
    const { proposal } = await proposed("Show the hours, rounded.", viewPage(["reports.summary"]));
    expect(proposal).toContain(
      'When the answer is custom, state the rule: "period.rounding": { "choice": "custom", "by": "answered", "reason": "<the rule>" }',
    );
    expect(proposal).toContain(
      'To take the usual default: "period.rounding": { "choice": "exact", "by": "defaulted", "reason": "The request names no rounding rule, so the add-on shows the time as it was logged." }',
    );
  });

  it("leaves no example with an open decision", async () => {
    const specs = readdirSync(examples).filter((name) =>
      existsSync(join(examples, name, "addon.spec.json")),
    );
    expect(specs.length).toBeGreaterThanOrEqual(14);
    for (const name of specs) {
      const report = await doctorAddonSpec({ directory: join(examples, name) });
      expect(open(report), name).toEqual([]);
    }
  });
});

describe("a handler that contradicts a recorded decision", () => {
  const view = "views.week";
  const handler = (
    window: string,
    options = `{ userId: ctx.userId, types: ["REGULAR"] }`,
  ) => `import { dayWindow, entryHours, json, timeEntriesIn } from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";

const handler: ViewHandler<"${view}"> = async (ctx) => {
  const week = ${window};
  let hours = 0;
  for await (const entry of timeEntriesIn(ctx.clockify, week, ${options})) hours += entryHours(entry);
  return json({ hours, zone: dayWindow.name });
};
export default handler;
`;
  const spec = (decisions: object) => ({
    ...base,
    views: {
      week: { uses: ["timeEntries.listForUser"], query: { from: "date", to: "date" } },
    },
    decisions,
  });
  const zone = (choice: string) => ({ "period.timeZone": { choice, by: "answered" } });

  it("is a finding of the spec check, with the place and both readings", async () => {
    const directory = await mkdtemp(join(tmpdir(), "decisions-check-"));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    await writeFile(join(directory, "addon.spec.json"), JSON.stringify(spec(zone("viewer"))));
    await generateFromSpec({ directory });
    await symlink(join(repository, "node_modules"), join(directory, "node_modules"), "junction");
    const file = join(directory, `src/handlers/${view}.ts`);
    const findings = async (source: string, decisions: object) => {
      await writeFile(file, source);
      await writeFile(join(directory, "addon.spec.json"), JSON.stringify(spec(decisions)));
      return (await checkAddonScopes({ directory })).findings;
    };

    const uses = ({ code }: { code: string }) =>
      !["E_CALL_UNDECLARED", "E_SCOPE_MISSING"].includes(code);
    /** The page of a viewer, whose zone the handler gets from `viewerCalendar`. */
    const calendar = (
      window: string,
      setup = "const { timeZone } = await viewerCalendar(ctx.clockify, ctx.claims);",
    ) =>
      handler(window)
        .replace("timeEntriesIn }", "timeEntriesIn, viewerCalendar }")
        .replace("  const week", `  ${setup}\n  const week`);
    const right = calendar("ctx.days(ctx.query.from, ctx.query.to, timeZone)");
    expect((await findings(right, zone("viewer"))).filter(uses)).toEqual([]);
    expect((await findings(right, zone("fixed"))).filter(uses)).toEqual([
      expect.objectContaining({ code: "E_DECISION_CONTRADICTED", decision: "period.timeZone" }),
    ]);

    // The token of a workspace owner names no zone, so ctx.days without one gives the owner UTC days.
    const tokenDays = handler("ctx.days(ctx.query.from, ctx.query.to)");
    // Without a recorded decision there is nothing to contradict.
    expect(await findings(tokenDays, {})).toEqual([]);
    for (const wrong of [
      tokenDays,
      handler("dayWindow(ctx.query.from, ctx.query.to, ctx.timeZone)"),
      handler('dayWindow(ctx.query.from, ctx.query.to, String(ctx.timeZone || "UTC"))'),
      calendar(
        "ctx.days(ctx.query.from, ctx.query.to, zone)",
        'const zone = typeof ctx.claims.timezone === "string" ? ctx.claims.timezone : "UTC";',
      ),
      calendar("dayWindow(ctx.query.from, ctx.query.to, timeZone)", "const { timeZone } = ctx;"),
    ]) {
      const [finding] = await findings(wrong, zone("viewer"));
      expect(finding, wrong).toMatchObject({
        code: "E_DECISION_CONTRADICTED",
        decision: "period.timeZone",
      });
      expect(finding!.message).toContain("so that the owner gets UTC");
      expect(finding!.message).toContain("viewerCalendar(ctx.clockify, ctx.claims)");
    }
    const contradicted = await findings(tokenDays, zone("fixed"));
    expect(contradicted).toEqual([
      expect.objectContaining({
        code: "E_DECISION_CONTRADICTED",
        item: view,
        decision: "period.timeZone",
        at: `src/handlers/${view}.ts:5`,
      }),
    ]);
    expect(contradicted[0]?.message).toContain("the viewer's token");
    expect(contradicted[0]?.message).toContain("`fixed`");
    expect(await findings(tokenDays, zone("workspace"))).toHaveLength(1);
    expect(await findings(tokenDays, zone("instants"))).toHaveLength(1);

    // A zone written in the code is the fixed reading, and so is dayWindow's own default, UTC.
    for (const window of [
      'ctx.days(ctx.query.from, ctx.query.to, "Europe/Belgrade")',
      'dayWindow(ctx.query.from, ctx.query.to, "UTC")',
      "dayWindow(ctx.query.from, ctx.query.to)",
    ]) {
      expect(await findings(handler(window), zone("fixed")), window).toEqual([]);
      expect(
        (await findings(handler(window), zone("viewer"))).map(({ code }) => code),
        window,
      ).toEqual(["E_DECISION_CONTRADICTED"]);
    }
    // The token's zone passed by name is no other zone. A zone from elsewhere proves nothing.
    const named = handler("dayWindow(ctx.query.from, ctx.query.to, ctx.timeZone)");
    // The two helpers of the client package that take a time zone.
    const dates = (name: string, window: string) =>
      `import { ${name} } from "@apet97/clockify115-sdk/dates";\n${handler(window)}`;
    const single = (zoneText: string) =>
      dates(
        "startOfDayIn",
        `{ start: startOfDayIn(ctx.query.from, ${zoneText}), end: startOfDayIn(ctx.query.to, ${zoneText}) }`,
      );
    const period = (zoneText: string) =>
      dates("localPeriod", `localPeriod(ctx.query.from, { timeZone: ${zoneText} })`);
    const codes = (found: readonly { code: string }[]) => [
      ...new Set(found.map(({ code }) => code)),
    ];
    for (const source of [single, period]) {
      expect(await findings(source('"UTC"'), zone("fixed"))).toEqual([]);
      for (const [zoneText, choice] of [
        ['"UTC"', "viewer"],
        ["ctx.timeZone", "viewer"],
        ["ctx.timeZone", "fixed"],
      ] as const)
        expect(
          codes(await findings(source(zoneText), zone(choice))),
          `${zoneText} ${choice}`,
        ).toEqual(["E_DECISION_CONTRADICTED"]);
    }
    // Far from UTC, its date is another day than the viewer's for a part of each day.
    const today = (day: string, before = "") =>
      calendar(
        `localPeriod(${day}, { timeZone, period: "day" })`,
        `const { timeZone } = await viewerCalendar(ctx.clockify, ctx.claims);${before}`,
      ).replace(/^/, 'import { dayIn, localPeriod } from "@apet97/clockify115-sdk/dates";\n');
    for (const source of [
      today("new Date(ctx.now()).toISOString().slice(0, 10)"),
      today('new Date(ctx.now()).toISOString().split("T")[0]!'),
      today(
        "day",
        "\n  const now = ctx.now();\n  const day = new Date(now).toISOString().slice(0, 10);",
      ),
    ]) {
      const [wrongDay, ...others] = (await findings(source, zone("viewer"))).filter(uses);
      expect(others).toEqual([]);
      expect(wrongDay, source).toMatchObject({ code: "E_DECISION_CONTRADICTED" });
      expect(wrongDay!.message).toContain("dayIn(ctx.now(), timeZone)");
    }
    for (const source of [
      today("dayIn(ctx.now(), timeZone)"),
      // The code moved the time first, or takes the date of something else.
      today("new Date(ctx.now() + 3_600_000).toISOString().slice(0, 10)"),
      today("new Date(ctx.query.from).toISOString().slice(0, 10)"),
    ])
      expect((await findings(source, zone("viewer"))).filter(uses), source).toEqual([]);
    // This page shows the viewer's own entries, so the viewer's zone is the one of the person who logged the time.
    expect((await findings(right, zone("user"))).filter(uses)).toEqual([]);
    const [notLogger, ...more] = await findings(named, zone("user"));
    expect(more).toEqual([]);
    expect(notLogger.message).toContain("viewerCalendar(ctx.clockify, ctx.claims)");
    const stored = handler("dayWindow(ctx.query.from, ctx.query.to, String(ctx.query.zone))");
    for (const choice of ["viewer", "user", "workspace", "fixed"])
      expect(await findings(stored, zone(choice)), choice).toEqual([]);

    // Listing running timers does not show whether the handler counts them: a handler may list them and count
    // each as zero seconds. A read that leaves them out cannot count them, as timer-checks.test.ts shows.
    const utcDays = 'ctx.days(ctx.query.from, ctx.query.to, "UTC")';
    const running = handler(utcDays, `{ userId: ctx.userId, running: true, types: ["REGULAR"] }`);
    const timers = (choice: string) => ({
      ...zone("fixed"),
      "period.runningTimers": { choice, by: "answered" },
    });
    expect(await findings(running, timers("skipped"))).toEqual([]);
    // It contradicts no decision, but it misses the timers from before the days (timer-checks.test.ts).
    expect(codes(await findings(running, timers("counted")))).toEqual(["E_OLDER_TIMERS"]);
    expect(await findings(handler(utcDays), timers("skipped"))).toEqual([]);
    expect(codes(await findings(handler(utcDays), timers("counted")))).toEqual([
      "E_DECISION_CONTRADICTED",
    ]);

    // The types of entries that the code reads against the answer about breaks, holidays and time off.
    const types = (choice: string) => ({
      ...zone("fixed"),
      "period.entryTypes": { choice, by: "answered" },
    });
    const reads = (value: string) => handler(utcDays, `{ userId: ctx.userId, types: ${value} }`);
    for (const [value, choice, others] of [
      ['["REGULAR"]', "work", ["all"]],
      ['"all"', "all", ["work"]],
      ['["REGULAR", "BREAK"]', "chosen", ["work", "all"]],
    ] as const) {
      expect(await findings(reads(value), types(choice)), value).toEqual([]);
      // The code can also read all and sort out the types that the reason names.
      expect(await findings(reads(value), types("chosen")), value).toEqual([]);
      for (const other of others)
        expect(await findings(reads(value), types(other)), `${value} ${other}`).toEqual([
          expect.objectContaining({
            code: "E_DECISION_CONTRADICTED",
            decision: "period.entryTypes",
          }),
        ]);
    }
    // The types count where the code gives them by name too.
    for (const [declared, options, reading] of [
      ['const types = "all";', "{ userId: ctx.userId, types }", "all"],
      ['const T = "all";', "{ userId: ctx.userId, types: T }", "all"],
      ['const options = { types: "all" } as const;', "options", "all"],
      ['const T = ["REGULAR"] as const;', "{ types: T }", "work"],
      ['const T = ["REGULAR", "BREAK"] as const;', "{ types: T }", "chosen"],
    ] as const) {
      const source = handler(utcDays, options).replace(
        "\nconst handler",
        `\n${declared}\nconst handler`,
      );
      expect((await findings(source, types(reading))).filter(uses), declared).toEqual([]);
      const other = reading === "all" ? "work" : "all";
      const [finding] = (await findings(source, types(other))).filter(uses);
      expect(finding, declared).toMatchObject({
        code: "E_DECISION_CONTRADICTED",
        decision: "period.entryTypes",
      });
      if (other === "work")
        expect(finding!.message).toContain(
          'timeEntriesIn(ctx.clockify, window, { types: ["REGULAR"] })',
        );
    }
    // The Clockify SDK's own helper gives every type.
    const peer = handler(utcDays)
      .replace("json, timeEntriesIn }", "json }")
      .replace(
        /timeEntriesIn\(.*\}\)/,
        "entriesStartingIn(ctx.clockify.timeEntries, ctx.userId, week)",
      );
    const imported = `import { entriesStartingIn } from "@apet97/clockify115-sdk/dates";\n${peer}`;
    expect(await findings(imported, types("all"))).toEqual([]);
    expect(await findings(imported, types("work"))).toHaveLength(1);
  }, 300_000);
});
