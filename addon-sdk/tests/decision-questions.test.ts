import { describe, expect, it } from "vitest";
import { compileSpec } from "../../create-clockify-addon/src/compile.mjs";
import {
  decisionRisks,
  decisionsOf,
  renderDecisions,
} from "../../create-clockify-addon/src/decisions.mjs";

/**
 * Questions that change what an add-on does and that no word of its own answers: a rest that moves to the next month,
 * time that comes late, a setting that changes while a message waits. Each comes from a part of the spec, or from such
 * a part and a word of the request.
 */
const base = {
  specVersion: 2,
  key: "draft",
  name: "Draft",
  description: "The first draft of an add-on.",
  runtime: "node",
  store: "sqlite",
  // The plan that has each operation, so no draft here fails for its plan.
  minimalSubscriptionPlan: "ENTERPRISE",
};
const tables = {
  migrations: [{ version: 1, statements: ["CREATE TABLE totals (workspace_id TEXT PRIMARY KEY)"] }],
};
const hosted = { settings: { kind: "hosted" } };
const page = (views: object, actions: object = {}) => ({
  components: { page: { type: "sidebar", views, actions } },
});
const job = (uses: readonly string[], every: string | undefined = "hour") => ({
  jobs: { check: { ...(every && { every }), uses } },
});
const service = (parts: object) => ({
  outside: { mail: { address: { typedBy: "ADMINS" }, ...parts } },
});
const sends = service({ sends: ["the name of a project and its hours"] });
const kept = {
  projections: { entries: { source: "timeEntries", fields: ["projectId"], running: false } },
};
const form = (id: string) => ({
  settings: {
    kind: "managed",
    tabs: [
      { id: "main", name: "Main", settings: [{ id, name: "Limit", type: "NUMBER", value: 75 }] },
    ],
  },
});

const states = (request: string, spec: object) =>
  decisionsOf({ ...base, ...spec }, compileSpec({ ...base, ...spec }), request);
const asked = (request: string, spec: object) =>
  states(request, spec)
    .filter(({ open }) => open)
    .map(({ point }) => point.id);

type Draft = readonly [request: string, spec: object];
const cases: readonly (readonly [
  id: string,
  raises: readonly (readonly [...draft: Draft, because: string])[],
  silent: readonly Draft[],
])[] = [
  [
    "limits.carryOver",
    [
      [
        "A client buys hours for each month, and unused hours move to the next month, up to a limit.",
        { ...job(["reports.detailed"]), ...tables },
        '`jobs.check` calls `reports.detailed`; the request says "unused hours" and "move to the next month".',
      ],
    ],
    [["Show the hours of each client by month.", { ...job(["reports.detailed"]), ...tables }]],
  ],
  [
    "limits.budget",
    [
      [
        "Warn the manager when a project has used its budget.",
        job(["projects.list", "reports.summary"]),
        '`jobs.check` calls `projects.list`; no setting and no input of the spec is a budget; the request says "budget".',
      ],
      // This figure is a part of the budget, not the budget.
      [
        "Warn the manager when a project has used its budget.",
        {
          ...job(["projects.list", "reports.summary"]),
          ...page({}, { save: { body: { budgetPercent: "number" } } }),
        },
        '`jobs.check` calls `projects.list`; no setting and no input of the spec is a budget; the request says "budget".',
      ],
    ],
    [
      ["Show the hours of each project.", job(["projects.list", "reports.summary"])],
      // The caller hands over the budget, or an admin sets it, so the one in Clockify does not count.
      ...(["number", "string"] as const).map((budget): Draft => [
        "Show how much of its budget a project has used.",
        page({ used: { query: { budget }, uses: ["projects.get", "reports.summary"] } }),
      ]),
      [
        "Warn the manager when a project has used the budget that an admin sets.",
        { ...job(["projects.list", "reports.summary"]), ...form("budgetHours") },
      ],
    ],
  ],
  [
    "period.billable",
    [
      [
        "Send our clients a time report by email.",
        job(["reports.detailed"]),
        '`jobs.check` calls `reports.detailed`; the request says "clients a time report".',
      ],
      [
        "We sell retainers. Show how much of each is used.",
        page({ list: { uses: ["reports.summary"] } }),
        '`components.page.views.list` calls `reports.summary`; the request says "retainers".',
      ],
    ],
    [
      // The flag of an entry is what this add-on sets. It adds nothing up.
      [
        "Make every entry of last month billable.",
        page(
          { list: { uses: ["timeEntries.listForUser"] } },
          { fix: { uses: ["timeEntries.update"] } },
        ),
      ],
      ["Show the hours of each client.", page({ list: { uses: ["reports.summary"] } })],
      // The request says which entries count.
      [
        "Show the billable amount of a period. Entries that are not billable add nothing.",
        page({ list: { uses: ["reports.detailed"] } }),
      ],
      [
        "Show the utilization of each person: all hours, divided by the capacity.",
        page({ list: { uses: ["timeEntries.listForUser"] } }),
      ],
    ],
  ],
  [
    "period.lateTime",
    [
      [
        "Tell us when somebody is below the weekly target.",
        { ...job(["reports.summary"]), ...tables },
        '`jobs.check` calls `reports.summary`; the add-on has tables of its own; the request says "weekly" and "target".',
      ],
      // This job reads the entries from a projection.
      [
        "Tell us when a client has used the hours of its monthly limit.",
        { ...kept, ...job(["clients.list"]) },
        '`projections.entries` calls `timeEntries.listForUser`; `projections.entries` is a table of the add-on; the request says "monthly".',
      ],
      // This one calls nothing of Clockify.
      [
        "On the 1st of each month, send the total hours of the last month to our payroll service.",
        { ...kept, ...job([]) },
        '`projections.entries` calls `timeEntries.listForUser`; `projections.entries` is a table of the add-on; the request says "each month", "last month" and "payroll".',
      ],
    ],
    [
      // A page reads the time as it is when somebody opens it.
      [
        "Show the hours of the last week.",
        { ...page({ list: { uses: ["reports.summary"] } }), ...tables },
      ],
      ["Show the hours of the last week.", { ...page({ list: {} }), ...kept }],
      // This quarter is a part of an hour.
      [
        "Round each entry up to the next quarter hour.",
        { ...job(["timeEntries.listForUser"]), ...tables },
      ],
      // A rule about each day has no end of a period.
      [
        "Nobody may work more than 10 hours a day and 48 hours a week.",
        { ...job(["timeEntries.listForUser"]), ...tables },
      ],
    ],
  ],
  [
    "settings.change",
    [
      [
        "Send the hours of each month.",
        { ...hosted, ...job(["reports.summary"]), ...tables },
        "`jobs.check` runs on a schedule; the add-on has tables of its own; the add-on has settings.",
      ],
      [
        "Send the hours of each month.",
        {
          ...page({}, { save: { body: { cycle: "string" } } }),
          ...job(["reports.summary"]),
          ...tables,
        },
        "`jobs.check` runs on a schedule; the add-on has tables of its own; `components.page.actions.save` changes data of the add-on.",
      ],
      [
        "Send a message for each new project.",
        { ...hosted, ...job([], undefined), ...sends },
        "the add-on sends data to `outside.mail`; `jobs.check` runs; the add-on has settings.",
      ],
    ],
    [
      ["Send the hours of each month.", { ...job(["reports.summary"]), ...tables }],
      // This job only wakes up an import after a restart, and the action only starts the import.
      [
        "Import a file.",
        {
          ...page({}, { start: { start: "import" } }),
          jobs: { import: { uses: ["expenses.create"] }, resume: { every: "hour" } },
          ...tables,
        },
      ],
    ],
  ],
  [
    "records.handEdits",
    [
      [
        "Archive a project that has used its hours.",
        job(["projects.update"]),
        "`jobs.check` calls `projects.update`.",
      ],
      ...["changed", "reconciled"].map(
        (hook) =>
          [
            "Archive a project that has used its hours.",
            {
              projections: {
                entries: { ...kept.projections.entries, [hook]: { uses: ["projects.update"] } },
              },
            },
            `\`projections.entries.${hook}\` calls \`projects.update\`.`,
          ] as const,
      ),
      [
        "Put the calendar into Clockify, and never overwrite what somebody changed.",
        page({}, { accept: { uses: ["timeEntries.create", "timeEntries.update"] } }),
        '`components.page.actions.accept` calls `timeEntries.update`; the request says "overwrite".',
      ],
    ],
    [
      // The person who presses the button sees what is there.
      ["Rename a project.", page({}, { rename: { uses: ["projects.update"] } })],
      [
        "Put a prefix in front of each long entry.",
        {
          webhooks: {
            entries: {
              events: ["NEW_TIME_ENTRY", "TIMER_STOPPED", "TIME_ENTRY_UPDATED"],
              uses: ["timeEntries.get", "timeEntries.update"],
            },
          },
        },
      ],
    ],
  ],
  [
    "money.rateSince",
    [
      [
        "Copy the prices of a client to its projects.",
        page({}, { copy: { uses: ["projects.updateUserHourlyRate"] } }),
        "`components.page.actions.copy` calls `projects.updateUserHourlyRate`.",
      ],
      [
        "Give each project the hourly rate of its client.",
        page({}, { copy: { uses: ["projects.update"] } }),
        '`components.page.actions.copy` calls `projects.update`; the request says "hourly rate".',
      ],
    ],
    [["Archive projects without time.", page({}, { archive: { uses: ["projects.update"] } })]],
  ],
  [
    "records.balance",
    [
      [
        "Read the days off of each person from a file.",
        page({}, { read: { uses: ["balances.update"] } }),
        "`components.page.actions.read` calls `balances.update`.",
      ],
    ],
    [["Show the days off of each person.", page({ list: { uses: ["balances.listForPolicy"] } })]],
  ],
  [
    "records.duplicates",
    [
      [
        "Import expenses from a file, and show duplicates before it starts.",
        page({}, { load: { uses: ["expenses.create"] } }),
        '`components.page.actions.load` calls `expenses.create`; the request says "duplicates".',
      ],
      [
        "Find the time that somebody saved twice.",
        page({}, { remove: { uses: ["timeEntries.delete"] } }),
        '`components.page.actions.remove` calls `timeEntries.delete`; the request says "saved twice".',
      ],
    ],
    [
      // The request says it: an event stays the same when its time changes.
      [
        "Put my calendar into Clockify. An event that was moved must not be there twice.",
        page({}, { accept: { uses: ["timeEntries.create"] } }),
      ],
      // The add-on makes no record, so nothing can be there twice.
      [
        "Count each entry once, also when Clockify sends the event twice.",
        page({ list: { uses: ["timeEntries.get"] } }),
      ],
      ["Import expenses from a file.", page({}, { load: { uses: ["expenses.create"] } })],
    ],
  ],
  [
    "records.undo",
    [
      [
        "Import expenses, and take an import back.",
        page({}, { load: { uses: ["expenses.create", "expenses.delete"] } }),
        '`components.page.actions.load` calls `expenses.create`; the request says "take an import back".',
      ],
    ],
    [
      [
        "Take an entry off the list when somebody corrects it.",
        page({}, { fix: { uses: ["timeEntries.update"] } }),
      ],
    ],
  ],
  [
    "request.measure",
    [
      [
        "Tell us when somebody is far below the target.",
        page({}),
        'no number setting of the spec gives the figure; the request says "far below".',
      ],
      [
        "Watch for forgotten timers, and tell the manager.",
        page({}),
        'no number setting of the spec gives the figure; the request says "forgotten".',
      ],
      [
        "Remind everybody on Monday morning. An event of a day becomes a normal working day.",
        page({}),
        'no number setting of the spec gives the figure; the request says "Monday morning" and "normal working day".',
      ],
    ],
    [
      ["Tell us when somebody is far below the target.", form("limit")],
      ["Tell us when somebody has less than 30 hours in a week.", page({})],
      // The request says who gives the figure.
      ["Stop each timer at a cut-off that an admin sets.", page({})],
      ["List the large entries of the last 7 days.", page({})],
    ],
  ],
  [
    "delivery.freeDays",
    [
      [
        "Remind everybody who has not logged time today.",
        { ...job(["users.list"]), ...sends },
        '`jobs.check` runs on a schedule; the add-on sends data to `outside.mail`; no handler calls `memberProfiles.get`; the request says "Remind".',
      ],
    ],
    [
      [
        "Remind everybody who has not logged time today.",
        { ...job(["users.list", "memberProfiles.get"]), ...sends },
      ],
      // Nothing runs at a time of its own, or nobody gets a message.
      ["Remind everybody who has not logged time.", page({})],
      ["Send the hours of each day to payroll.", { ...job(["users.list"]), ...sends }],
    ],
  ],
  [
    "delivery.lostAnswer",
    [
      // The request has no word for a message.
      [
        "Warn the manager before a project passes its limit.",
        { ...job(["reports.summary"]), ...sends },
        "`jobs.check` runs; the add-on sends data to `outside.mail`.",
      ],
      [
        "Send the hours of each week by e-mail.",
        job(["reports.summary"]),
        '`jobs.check` runs; the request says "e-mail".',
      ],
    ],
    [
      ["Warn the manager before a project passes its limit.", job(["reports.summary"])],
      // This service gets the login for a read, and no message.
      [
        "Copy the time of another tool into Clockify.",
        {
          ...job(["timeEntries.createForUser"]),
          ...service({ sends: ["the login of the admin"], reads: ["the time of each person"] }),
        },
      ],
    ],
  ],
];

describe("the questions that change the result", () => {
  it.each(cases)(
    "asks %s where the request leaves it open, and nowhere else",
    (id, raises, silent) => {
      for (const [request, spec, because] of raises) {
        const state = states(request, spec).find(({ point }) => point.id === id)!;
        expect(state.open, request).toBe(true);
        // What a person reads: the question, why it is asked, the example and what each option does to it.
        const text = renderDecisions([state]);
        expect(text).toContain(`### \`${id}\`: ${state.point.question}`);
        expect(text).toContain(`Asked because ${because}`);
        expect(text).toContain(`Example: ${state.point.scene}`);
        for (const option of state.point.options)
          expect(text).toContain(`- \`${option.id}\`: ${option.label} ${option.example}`);
      }
      for (const [request, spec] of silent) expect(asked(request, spec), request).not.toContain(id);
    },
  );

  it("shows what each answer does to one example", () => {
    const [[request, spec]] = cases[0]![1] as [readonly [string, object, string]];
    const [state] = states(request, spec).filter(({ point }) => point.id === "limits.carryOver");
    expect(renderDecisions([state!]).join("\n")).toContain(
      `Example: Ana's company sells a client 10 hours for each month, and at most 15 hours may move on. The client uses nothing in January and February, and 30 hours in March.

- \`lapses\`: It is lost. Each period starts with its own limit. Every month starts with 10 hours. March is 20 hours over.
- \`once\`: It moves to the next period, and is lost at the end of that one. The reason names the most that can move, and the period whose terms set it. February and March start with 20 hours each, because what came from January is lost at the end of February. March is 10 hours over, and April starts with 10.
- \`adds-up\`: It moves to the next period, and what is left there moves again. The reason names the most that can move, and the period whose terms set it. February starts with 20 hours. March starts with 25: its own 10, and the 15 that may move. March is 5 hours over, and April starts with 10.
- \`both-ways\`: It moves to the next period, and what was used above the limit is taken off the next period. The reason names the most that can move, the period whose terms set it, and whether it can move again. When what is left can move again, March starts with 25 hours and is 5 hours over. April then starts with 5 hours.`,
    );
    // The rule is part of the answer, so an answer without it is refused.
    const once = { "limits.carryOver": { choice: "once", by: "answered" } };
    expect(() => compileSpec({ ...base, ...spec, decisions: once })).toThrow(
      /limits\.carryOver.*needs a reason that states the rule/,
    );
  });

  it("names no risk for a word that says nothing without its part of the spec", () => {
    const risks = (request: string, spec: object) =>
      decisionRisks(states(request, spec), { ...base, ...spec }).join("\n");
    // A page that shows rates and budgets by month sets none of them, and its form has the figure.
    expect(
      risks("Show rates, budgets and billable hours by month that are far below a limit.", form),
    ).not.toMatch(/rateSince|limits\.budget|period\.(?:billable|lateTime)|request\.measure/);
    // These words ask for something that the spec does not have yet.
    expect(risks("Take an import back.", page({}))).toContain(
      "no part of the spec raises `records.undo`",
    );
  });

  it("does not list a word without a measure, or a lost answer, as not asked", () => {
    const text = renderDecisions(
      states("Show the hours of each project.", job(["reports.summary"])),
    ).join("\n");
    expect(text).toMatch(/### Not asked[^#]*- `limits\.carryOver`: [^#]*- `period\.billable`: /);
    expect(text).not.toMatch(/request\.measure|delivery\.lostAnswer/);
  });
});
