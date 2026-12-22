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
import { decisionRequests } from "./fixtures/decision-requests.js";

const repository = resolve(import.meta.dirname, "../..");
const examples = join(repository, "examples");

const invariants = `import { defineInvariants } from "@apet97/clockify-addon-sdk/testing";
export const invariants = defineInvariants({
  invariants: [{ name: "each manager is listed once", check: () => undefined }],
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

describe("the decisions of a request", { timeout: 120_000 }, () => {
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

  it("asks what each request leaves open, and little else", async () => {
    const asked = new Map<string, readonly string[]>();
    const alarms: string[] = [];
    const misses: string[] = [];
    for (const { task, open: left, stated, ...idea } of decisionRequests) {
      const read = (path: string) => readFile(join(repository, "benchmark", path), "utf8");
      const request = task ? await read(`tasks/${task}/request.md`) : idea.request!;
      const spec = task
        ? (JSON.parse(await read(`solutions/${task}/platform/addon.spec.json`)) as object)
        : { ...base, ...idea.spec };
      const { directory, at } = await started(request, { ...spec, decisions: {} });
      const found = open(await proposeAddon({ directory }));
      const name = task ?? request.split(".")[0]!;
      asked.set(name, found);
      for (const id of found) if (![...left, ...stated].includes(id)) alarms.push(`${name}: ${id}`);
      const missed = left.filter((id) => !found.includes(id));
      for (const id of missed) misses.push(`${name}: ${id}`);
      // A question that the kit misses is still in the proposal, among those that were not asked.
      if (missed.length) {
        const rest = (await readFile(at("workflow/PROPOSAL.md"), "utf8")).split("### Not asked")[1];
        for (const id of missed) expect(rest, name).toContain(`- \`${id}\`: `);
      }
    }
    expect(asked.size).toBe(44);
    // Reads of time entries or reports that cover no period: all dates, one overlap, the whole budget.
    expect(alarms).toEqual([
      "t19-budget-burn: period.timeZone",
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
        for (const operation of rule.uses ?? []) expect(known, point.id).toContain(operation);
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
    const zone = decisionPoints.find((point) => point.id === "period.timeZone");
    const always = zone?.raisedBy.filter((rule) => !rule.words).flatMap((rule) => rule.uses ?? []);
    expect([...(always ?? [])].sort()).toEqual(periodReads.sort());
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
  const view = "components.hours.views.week";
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
    components: {
      hours: {
        type: "sidebar",
        views: {
          week: { uses: ["timeEntries.listForUser"], query: { from: "date", to: "date" } },
        },
      },
    },
    decisions,
  });
  const zone = (choice: string) => ({ "period.timeZone": { choice, by: "answered" } });

  it("is a finding of the spec check, with the place and both readings", async () => {
    const directory = await mkdtemp(join(tmpdir(), "decisions-check-"));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    await generateFromSpec({ directory, spec: spec(zone("viewer")) });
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
    expect(await findings(named, zone("user"))).toHaveLength(1);
    const stored = handler("dayWindow(ctx.query.from, ctx.query.to, String(ctx.query.zone))");
    for (const choice of ["viewer", "user", "workspace", "fixed"])
      expect(await findings(stored, zone(choice)), choice).toEqual([]);

    // Listing running timers does not show whether the handler counts them: a handler may list them and count
    // each as zero seconds. So no reading of period.runningTimers comes from the code, and none is contradicted.
    const utcDays = 'ctx.days(ctx.query.from, ctx.query.to, "UTC")';
    const running = handler(utcDays, `{ userId: ctx.userId, running: true, types: ["REGULAR"] }`);
    const timers = (choice: string) => ({
      ...zone("fixed"),
      "period.runningTimers": { choice, by: "answered" },
    });
    for (const choice of ["counted", "skipped"]) {
      expect(await findings(running, timers(choice)), choice).toEqual([]);
      expect(await findings(handler(utcDays), timers(choice)), choice).toEqual([]);
    }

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
