/**
 * Add-on requests with the questions that each one leaves open, read from the words of the request alone.
 * `open`: the request does not say, and another answer gives another add-on. `stated`: the request gives the
 * answer, so the question asks for a record of it. Any other question about the request is a false alarm.
 *
 * A `task` is a request in benchmark/tasks, with the spec of its platform solution. The others are ideas for
 * add-ons, one or two sentences long as people write them, with the spec that an author would draft.
 */
export interface DecisionRequest {
  readonly task?: string;
  readonly request?: string;
  readonly spec?: object;
  readonly open: readonly string[];
  readonly stated: readonly string[];
}

const zone = "period.timeZone";
const week = "period.weekStart";
const running = "period.runningTimers";
const types = "period.entryTypes";
const rounding = "period.rounding";
const viewers = "people.viewers";
const covered = "people.covered";
const inactive = "people.inactiveUsers";
const amount = "money.amount";
const currency = "money.currency";
const zero = "settings.zero";
const archived = "records.archivedProjects";
const deleted = "records.deletedEntries";
const lostAnswer = "delivery.lostAnswer";
const carryOver = "limits.carryOver";
const budget = "limits.budget";
const billable = "period.billable";
const lateTime = "period.lateTime";
const handEdits = "records.handEdits";
const rateSince = "money.rateSince";
const balance = "records.balance";
const duplicates = "records.duplicates";
const undo = "records.undo";
const measure = "request.measure";

/** Hours of all users in a range of UTC days, finished entries only. */
const allUsers = [zone, running, covered, inactive];

const page = (views: object = {}, actions: object = {}) => ({
  components: { page: { type: "sidebar", views, actions } },
});
const stores = {
  migrations: [
    {
      version: 1,
      statements: [
        "CREATE TABLE records (workspace_id TEXT NOT NULL, addon_id TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (workspace_id, addon_id, id))",
      ],
    },
  ],
};
const entryEvents = [
  "NEW_TIME_ENTRY",
  "TIMER_STOPPED",
  "TIME_ENTRY_UPDATED",
  "TIME_ENTRY_SPLIT",
  "TIME_ENTRY_DELETED",
  "TIME_ENTRY_RESTORED",
];

export const decisionRequests: readonly DecisionRequest[] = [
  { task: "t01-long-entry-flag", open: [zero], stated: [running] },
  { task: "t02-default-description", open: [running], stated: [] },
  { task: "t03-project-task-template", open: [], stated: [] },
  { task: "t04-client-tag", open: [], stated: [] },
  { task: "t05-billable-hashtags", open: [running], stated: [] },
  { task: "t06-cap-entry-length", open: [zero], stated: [running] },
  // A deleted entry is stated. A restored one is not.
  { task: "t07-entry-counter", open: [types, running, viewers, deleted], stated: [] },
  { task: "t08-ticket-keys", open: [running], stated: [] },
  { task: "t09-tag-normalizer", open: [], stated: [] },
  { task: "t10-hours-by-project", open: [types, viewers, archived], stated: allUsers },
  // The amounts are in the default currency. The request does not say what an amount in another one does.
  {
    task: "t11-billable-amount",
    open: [types, viewers, currency],
    stated: [...allUsers, amount, billable],
  },
  { task: "t12-my-day-local", open: [types], stated: [zone, running, viewers] },
  { task: "t13-csv-export", open: [types, viewers, archived], stated: allUsers },
  { task: "t14-rounded-time", open: [types], stated: [zone, running, rounding, viewers] },
  {
    task: "t15-profit",
    open: [types, currency],
    stated: [...allUsers, viewers, amount, billable],
  },
  { task: "t16-utilization", open: [types, viewers], stated: [...allUsers, billable] },
  { task: "t17-week-total", open: [types], stated: [zone, week, running, viewers] },
  { task: "t18-client-hours", open: [types, viewers, archived], stated: allUsers },
  // The request covers all dates, so no day starts anywhere.
  {
    task: "t19-budget-burn",
    open: [types, viewers, currency],
    stated: [running, covered, inactive, amount, billable, budget],
  },
  { task: "t20-admin-archive-tag", open: [], stated: [viewers] },
  { task: "t21-notes-uninstall", open: [], stated: [] },
  { task: "t22-daily-target", open: [types, zero], stated: [zone, running, viewers] },
  { task: "t23-overtime-job", open: [types, viewers, zero], stated: [...allUsers, week] },
  { task: "t24-fill-descriptions", open: [types], stated: [zone, running, viewers] },
  { task: "t25-entry-count", open: [], stated: [types, ...allUsers, viewers] },
  {
    task: "t26-overlap-finder",
    open: [types, running],
    stated: [zone, viewers, covered, inactive, rounding],
  },
  { task: "t27-holiday-flag", open: [running], stated: [zone] },
  { task: "t28-billable-sweep", open: [running], stated: [types, zone, viewers, covered] },
  {
    task: "t29-invoice-preview",
    open: [types, running, archived],
    stated: [zone, rounding, viewers, covered, inactive, amount, currency, billable],
  },
  { task: "t30-standard-tags", open: [], stated: [] },
  { task: "t31-payroll-week", open: [types, viewers], stated: [...allUsers, week] },
  // A person without hours is listed, so a deactivated person changes the list.
  {
    task: "t32-under-hours",
    open: [types, viewers, inactive, zero],
    stated: [zone, week, running, covered],
  },
  { task: "t33-team-hours-board", open: [viewers], stated: [running, types, deleted] },
  {
    request:
      "Find overlapping and duplicate time entries. One click trims, merges or deletes one of them.",
    spec: {
      ...page(
        { overlaps: { uses: ["timeEntries.listForUser"] } },
        {
          fix: {
            uses: ["timeEntries.get", "timeEntries.update", "timeEntries.delete"],
          },
        },
      ),
      webhooks: { entries: { events: entryEvents, uses: ["timeEntries.get"] } },
      ...stores,
    },
    // Two instants overlap in every time zone.
    open: [types, running, viewers, deleted, duplicates],
    stated: [],
  },
  {
    request:
      "Watch for forgotten timers. When a timer runs too long, tell the person's manager. Stop every timer at the cut-off.",
    spec: {
      webhooks: { timers: { events: ["NEW_TIMER_STARTED"], uses: ["users.findUserTeamManagers"] } },
      jobs: {
        watch: { every: "hour", uses: ["timeEntries.listInProgress", "timeEntries.update"] },
      },
      ...stores,
    },
    // A cut-off can be a time of the day.
    open: [viewers, zone, measure],
    stated: [running, covered],
  },
  {
    request:
      "Set targets of hours for people and projects. Send an alert to Slack or Microsoft Teams when someone is below or above the target of the week.",
    spec: {
      ...page({ people: { uses: ["users.list"] } }),
      jobs: { check: { every: "day", uses: ["reports.summary"] } },
      ...stores,
    },
    open: [types, zone, week, running, viewers, inactive, lostAnswer, lateTime],
    stated: [],
  },
  {
    request:
      "Check working time rules: a maximum per day and per week, a minimum rest between shifts and a minimum break. List the violations.",
    spec: {
      ...page({ violations: {} }),
      webhooks: { entries: { events: entryEvents, uses: ["timeEntries.get"] } },
      jobs: { check: { every: "day", uses: ["reports.attendance"] } },
      ...stores,
    },
    open: [types, zone, week, running, viewers, deleted],
    stated: [],
  },
  {
    request:
      "Show a client its retainer on a page behind a link: the hours used and remaining, the rollover and the history of each month.",
    spec: {
      links: { retainer: {} },
      jobs: { snapshot: { every: "day", uses: ["projects.get", "reports.summary"] } },
      ...stores,
    },
    // The client compares the hours with an invoice, and the invoice can be rounded.
    open: [types, zone, running, rounding, carryOver, billable, lateTime],
    stated: [viewers, amount],
  },
  {
    request:
      "When a project reaches 100% of its budget, archive it or flag it. Tell the project manager at each threshold.",
    spec: {
      webhooks: { entries: { events: entryEvents, uses: ["timeEntries.get"] } },
      jobs: {
        progress: {
          every: "hour",
          uses: ["projects.get", "projects.update", "reports.summary"],
        },
      },
      ...stores,
    },
    // The budget covers the whole project, or a period that Clockify repeats. A person can restore the project.
    open: [types, running, amount, currency, deleted, budget, lateTime, handEdits],
    stated: [viewers],
  },
  {
    request:
      "Email a report to people outside the workspace for our own billing cycle, for example from the 15th to the 14th.",
    spec: {
      ...page({ recipients: {} }),
      jobs: { deliver: { every: "day", uses: ["reports.detailed"] } },
      ...stores,
    },
    // A detailed report can show amounts.
    open: [types, zone, running, amount, currency, lostAnswer, billable, lateTime],
    stated: [viewers],
  },
  {
    request:
      "Turn calendar events into time entries. Match keywords to a project and tags, and accept a whole day or week at once.",
    spec: {
      ...page(
        { events: { query: { from: "date", to: "date" }, uses: ["projects.list", "tags.list"] } },
        { accept: { uses: ["timeEntries.create"] } },
      ),
      ...stores,
    },
    open: [zone, week, archived],
    stated: [viewers],
  },
  {
    request:
      "Remind people on a schedule to submit their timesheet, and remind managers to approve.",
    spec: {
      jobs: { remind: { every: "day", uses: ["approvals.list", "users.list"] } },
      ...stores,
    },
    open: [zone, viewers, covered, inactive],
    stated: [],
  },
  {
    request:
      "Check the time entries of each project against its own rules: required fields, tags, a pattern for the description and a maximum duration. List the violations.",
    spec: {
      ...page({ violations: {} }),
      webhooks: {
        entries: { events: entryEvents, uses: ["timeEntries.get", "timeEntries.update"] },
      },
      ...stores,
    },
    open: [types, running, viewers, deleted],
    stated: [],
  },
  {
    request:
      "Import expenses, time off balances and new rates of existing users from a file. Show a preview, find duplicates and undo an import.",
    spec: {
      ...page(
        { preview: { uses: ["users.list", "projects.list", "expenses.list"] } },
        { undo: { uses: ["expenses.delete"] } },
      ),
      jobs: {
        import: {
          uses: ["expenses.create", "balances.update", "workspaces.updateUserHourlyRate"],
        },
      },
      ...stores,
    },
    // An expense in the file has a day.
    open: [
      zone,
      amount,
      currency,
      viewers,
      inactive,
      archived,
      rateSince,
      balance,
      duplicates,
      undo,
    ],
    stated: [],
  },
  {
    request:
      "Set an hourly rate on a client and give it to all projects of the client, also to new ones.",
    spec: {
      ...page({ rates: { uses: ["clients.list"] } }),
      webhooks: {
        projects: { events: ["NEW_PROJECT"], uses: ["projects.get", "projects.update"] },
      },
      jobs: { apply: { uses: ["projects.list", "projects.update"] } },
      ...stores,
    },
    open: [amount, currency, archived, handEdits, rateSince],
    stated: [],
  },
];
