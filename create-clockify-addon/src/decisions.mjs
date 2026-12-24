import { givesReason, refuse } from "./schema.mjs";
import { settingFields } from "./setting-advice.mjs";

/**
 * The decision points of a request: questions with more than one valid reading, which no test of the
 * add-on can answer. A point applies when one of its `raisedBy` rules holds. Every condition of a rule
 * reads the spec, except `words`, which needs a word of the point in the request, and `platform`, which
 * compares the products that the request names with the spec. A word can so raise a question, and no word
 * answers or removes one. A rule that lacks only the word puts the point in the proposal's list of
 * questions that were not asked, unless the point is `unlisted`. A point without `words` depends on the spec, or on
 * the spec and a product. `commonWords` say nothing without that part of the spec, so no risk names them.
 */

/** Operations that read records of a period, so the period's bounds need a time zone. */
const periodReads = [
  "timeEntries.listForUser",
  "reports.detailed",
  "reports.summary",
  "reports.weekly",
  "reports.attendance",
  "expenseReport.generateDetailedReportV1",
  "sharedReports.view",
  "holidays.listInPeriod",
  "timeOff.list",
  "scheduling.list",
  "scheduling.listPerProject",
  "scheduling.listOnProject",
  "scheduling.getUsersCapacityFiltered",
  "scheduling.getUserCapacity",
  "schedulingDeprecated.getProjectTotals",
];
/** Operations that return time entries or totals of them. */
const timeReads = [
  "timeEntries.listForUser",
  "reports.detailed",
  "reports.summary",
  "reports.weekly",
  "reports.attendance",
];
/** Operations on records that carry an amount in a currency of their own. */
const amountRecords = [
  "expenses.list",
  "expenses.get",
  "expenses.create",
  "expenses.update",
  "expenseReport.generateDetailedReportV1",
  "invoices.list",
  "invoices.get",
  "invoices.filter",
  "invoices.create",
  "invoiceItems.create",
];
/** Operations that read or set a rate, an estimate or records that have a billable and a cost amount. */
const moneyUses = [
  ...timeReads,
  "projects.list",
  "projects.get",
  "projects.update",
  "projects.updateEstimate",
  "projects.updateUserHourlyRate",
  "projects.updateUserCostRate",
  "tasks.updateBillableRate",
  "tasks.updateCostRate",
  "workspaces.updateBillableRate",
  "workspaces.updateCostRate",
  "workspaces.updateUserHourlyRate",
  "workspaces.updateUserCostRate",
];
const reports = timeReads.filter((operation) =>
  operation.startsWith("reports."),
);
const peopleLists = ["users.list", "users.filterWorkspaceUsers"];
const peopleReads = [
  ...peopleLists,
  "users.findUserTeamManagers",
  "userGroups.list",
];
/** Operations that read records of people or of a client: what one person may not see of another. */
export const recordReads = [
  ...timeReads,
  "timeEntries.listInProgress",
  "timeEntries.getMultipleTimeEntries",
  "sharedReports.view",
  "approvals.list",
  "expenses.list",
  "expenses.get",
  "expenses.downloadReceipt",
  "expenseReport.generateDetailedReportV1",
  "invoices.list",
  "invoices.get",
  "invoices.filter",
  "invoices.export",
  "invoicePayments.list",
  "timeOff.list",
  "balances.listForPolicy",
  "balances.getForUser",
  "balanceAssignment.getBalanceAssignmentsForUserAndPolicy",
  "scheduling.list",
  "scheduling.listPerProject",
  "scheduling.listOnProject",
  "scheduling.getUsersCapacityFiltered",
  "scheduling.getUserCapacity",
  "schedulingDeprecated.getProjectTotals",
  "memberProfiles.get",
];
/** Events that tell an add-on about a time entry as it changes. */
const entryEvents = [
  "NEW_TIME_ENTRY",
  "TIME_ENTRY_UPDATED",
  "TIME_ENTRY_DELETED",
  "TIME_ENTRY_RESTORED",
];
/** Operations that set a rate. Each takes a `since` date, from which the rate counts. */
const rateWrites = [
  "projects.updateUserHourlyRate",
  "projects.updateUserCostRate",
  "tasks.updateBillableRate",
  "tasks.updateCostRate",
  "workspaces.updateBillableRate",
  "workspaces.updateCostRate",
  "workspaces.updateUserHourlyRate",
  "workspaces.updateUserCostRate",
];
/** Operations that write a value which people set in Clockify too: a rate, a budget, the members or the state of a project. */
const sharedValues = [
  ...rateWrites,
  "projects.update",
  "projects.updateEstimate",
  "projects.updateMemberships",
  "tasks.update",
  "clients.update",
  "users.updateUserCustomFieldValue",
];
/** Operations that tell on which days a person works, or how many hours on each day. */
const workingDayReads = [
  "memberProfiles.get",
  "scheduling.getUsersCapacityFiltered",
  "scheduling.getUserCapacity",
];
/** Operations that make a record which can be there already. */
const recordCreates = [
  "timeEntries.create",
  "timeEntries.createForUser",
  "expenses.create",
];
/** Operations that an add-on can be asked to take back. */
const recordWrites = [
  ...recordCreates,
  ...sharedValues,
  "timeEntries.update",
  "timeEntries.updateForUser",
  "expenses.update",
  "balances.update",
  "projects.create",
  "tasks.create",
  "clients.create",
  "invoices.create",
];
/** The words for a role that Clockify has no single setting for. "Admin" and "project manager" name one. */
const roleWords =
  /\b(?:(?<!\b(?:team|project) )managers?|(?:team|account|group|department|division)[ -](?:leads?|heads?)|heads? of (?:the )?(?:department|division)|team leaders?|supervisors?|superiors|fore(?:man|men)|boss(?:es)?|approvers?|(?:my|your|his|her|their|the) (?:team|crew))\b/gi;
/**
 * The words for money. "Payroll" is not here: a request for payroll hours has no amount. A bare "rate" or "spent"
 * is not either: a utilization rate is no price, and people spend time.
 */
const moneyWords =
  /\b(?:costs?|revenue|margins?|mark-?ups?|wages?|salar(?:y|ies)|(?:invoice|labou?r) values?|owe[sd]?|profit(?:s|able|ability)?|amounts?(?! of (?:time|hours))|budgets?|(?:hourly|daily|day|billable|billing|cost|pay|labou?r|overtime|exchange|default|new|old|our|their|(?:client|project|task|user|member|person|employee|contractor)(?:'s)?) rates?(?![- ]limit)|pric(?:e|es|ing)|fees?|money|how much (?:(?:we|was|is|has been|had been) )?spent|earn(?:ed|ings)|currenc(?:y|ies)|USD|EUR|GBP|dollars?|euros?)\b|[$€£]/gi;

/**
 * The products behind the runtimes and stores of a spec, and whether a spec uses each. The table is closed: it has the
 * values that `runtime` and `store` can take, and a request in any language spells these names the same.
 */
const products = [
  {
    name: "Cloudflare",
    spelled: /\bcloudflare\b/i,
    used: ({ runtime }) => runtime === "worker",
  },
  {
    name: "Node.js",
    spelled: /\bnode\.?js\b/i,
    used: ({ runtime }) => runtime === "node",
  },
  {
    name: "PostgreSQL",
    spelled: /\bpostgres(?:ql)?\b/i,
    used: ({ store }) => store === "postgres",
  },
  // D1 is a SQLite database.
  {
    name: "SQLite",
    spelled: /\bsqlite\b/i,
    used: ({ store }) => store === "sqlite" || store === "d1",
  },
];

const peopleScene =
  'The workspace has Olga (owner), Ana (admin), Mark (team manager of Ivan and Lea), Petra (project manager of "Website"), Ivan and Lea (regular members).';

export const decisionPoints = Object.freeze([
  {
    id: "hosting.platform",
    group: "hosting",
    question: "Where does the add-on run, and where does it keep its data?",
    raisedBy: [{ platform: true }],
    scene:
      "Olga owns the workspace and installs the add-on. Her company has a Cloudflare account and no server of its own.",
    options: [
      {
        id: "worker-d1",
        label:
          "On Cloudflare Workers, with a D1 database: `runtime` `worker` and `store` `d1`.",
        example:
          "The add-on runs in the company's Cloudflare account. Nobody looks after a server.",
      },
      {
        id: "node-sqlite",
        label:
          "On one server with Node.js and a SQLite file: `runtime` `node` and `store` `sqlite`.",
        example:
          "Olga's company needs a server that is always on, and backups of its disk.",
      },
      {
        id: "node-postgres",
        label:
          "On servers with Node.js and a PostgreSQL database: `runtime` `node` and `store` `postgres`.",
        example:
          "Olga's company needs a server and a PostgreSQL database. A second server can share the work.",
      },
    ],
  },
  {
    id: "period.timeZone",
    group: "periods",
    question: "In which time zone does a day, a week or a month start?",
    raisedBy: [
      { uses: periodReads, outsideStops: true },
      { uses: periodReads, words: true },
      { dates: true },
      { uses: ["holidays.list"], words: true },
      { events: entryEvents, stores: true, words: true },
      { jobs: true, words: true },
    ],
    words:
      /\b(?:today|yesterday|tomorrow|daily|(?:bi)?weekly|monthly|days?|weeks?|fortnight(?:s|ly)?|weekends?|months?|midnight|time ?zones?|timesheets?|(?:mon|tues|wednes|thurs|fri|satur|sun)days?)\b/gi,
    scene:
      "Ana works in Belgrade (UTC+1). She starts an entry at 00:30 on Monday 12 January 2026, her time. That is 23:30 on Sunday 11 January in UTC, and 18:30 on Sunday in New York, where Mark works.",
    options: [
      {
        id: "viewer",
        label: "The time zone of the person who looks at the result.",
        example:
          "When Mark opens the page, the entry counts for Sunday, in the week of 5 January. When Ana opens it, the entry counts for Monday, in the week of 12 January. Two people can see different totals.",
      },
      {
        id: "user",
        label:
          "The time zone of the person who logged the time, from their Clockify profile.",
        example:
          "The entry counts for Monday 12 January for every viewer, because it was Monday for Ana. An entry of Mark at the same instant counts for his Sunday.",
      },
      {
        id: "workspace",
        label:
          "One time zone for the workspace, which an admin sets in the add-on.",
        example:
          "With Europe/Belgrade set, the entry counts for Monday 12 January for everyone, also for Mark.",
      },
      {
        id: "fixed",
        label:
          "One time zone written in the code: UTC, unless the reason names another.",
        example:
          "The entry counts for Sunday 11 January for everyone, also for Ana, who logged it on her Monday.",
      },
      {
        id: "instants",
        label:
          "No calendar day. The add-on reads exact instants, such as the last 24 hours or one entry's own start and end.",
        example:
          "The entry is neither Sunday's nor Monday's. The add-on shows no total for a day, a week or a month.",
      },
    ],
  },
  {
    id: "period.weekStart",
    group: "periods",
    question: "On which day does a week start?",
    raisedBy: [
      { uses: ["reports.weekly"] },
      { weeks: true },
      { uses: periodReads, words: true },
      { dates: true, words: true },
      { events: entryEvents, stores: true, words: true },
      { jobs: true, words: true },
    ],
    words:
      /\b(?:(?:bi)?weekly|weeks?|weekends?|fortnight(?:s|ly)?|mondays?|sundays?|saturdays?)\b/gi,
    scene:
      "Ana logs 4 hours on Sunday 11 January 2026. Her Clockify profile starts the week on Monday. Mark's profile starts it on Sunday.",
    options: [
      {
        id: "monday",
        label: "Every week runs from Monday to Sunday.",
        example:
          "Ana's 4 hours belong to the week of 5 to 11 January, for everyone.",
      },
      {
        id: "sunday",
        label: "Every week runs from Sunday to Saturday.",
        example:
          "Ana's 4 hours open the week of 11 to 17 January, for everyone.",
      },
      {
        id: "profile",
        label:
          "The week start in the Clockify profile of the person whose time zone the period uses.",
        example:
          "On Ana's own page the 4 hours close the week of 5 to 11 January. On Mark's page the same Sunday opens the week of 11 to 17 January.",
      },
      {
        id: "workspace",
        label: "The week start in the Clockify settings of the workspace.",
        example:
          "With Sunday set for the workspace, Ana's 4 hours open the week of 11 to 17 January, although her own profile says Monday.",
      },
      {
        id: "setting",
        label: "The weekday that an admin sets in the add-on.",
        example:
          "With Thursday set, Ana's 4 hours belong to the week of 8 to 14 January, for everyone.",
      },
      {
        id: "no-weeks",
        label: "The add-on shows and totals no week.",
        example:
          "Ana's 4 hours appear under their day, their month or a range that the user picks, never under a week.",
      },
    ],
  },
  {
    id: "period.runningTimers",
    group: "periods",
    question: "Does a timer that is still running count?",
    raisedBy: [
      { uses: timeReads },
      { events: ["NEW_TIME_ENTRY", "TIME_ENTRY_UPDATED"] },
    ],
    scene:
      "Ana started a timer at 09:00. It is still running at 11:00, when the add-on reads her time.",
    options: [
      {
        id: "counted",
        label: "A running timer counts, up to the moment of the read.",
        example:
          "Ana's total includes 2 hours for the timer, and the figure grows with each look. An add-on that edits entries edits the timer's entry too.",
      },
      {
        id: "skipped",
        label: "Only finished entries count.",
        example:
          "The timer adds nothing until Ana stops it. At 11:00 her total does not show the 2 hours. An add-on that edits entries waits for the stop.",
      },
    ],
    suggestion: {
      choice: "skipped",
      reason:
        "A running timer has no end, so it has no fixed duration yet. The kit's timeEntriesIn skips it too.",
    },
  },
  {
    id: "period.entryTypes",
    group: "periods",
    question: "Do breaks, holidays and time off count?",
    raisedBy: [{ uses: timeReads }, { events: entryEvents, stores: true }],
    scene:
      "On Monday 12 January 2026 Ana logs 7 hours of work and a break of 30 minutes. On Tuesday she is on leave, and Clockify holds a time-off entry of 8 hours for that day. Clockify gives each of the three as a time entry, with the type REGULAR, BREAK or TIME_OFF.",
    options: [
      {
        id: "work",
        label: "Only working time: entries of the type REGULAR.",
        example: "Ana's total for the two days is 7 hours.",
      },
      {
        id: "all",
        label: "Every entry, whatever its type.",
        example: "Ana's total for the two days is 15.5 hours.",
      },
      {
        id: "chosen",
        label: "The types that the reason names, or each type on its own line.",
        example:
          "With work and breaks, Ana's total for the two days is 7.5 hours.",
      },
    ],
    suggestion: {
      choice: "work",
      reason:
        "The request asks for the time that people worked. Breaks, holidays and time off are not work.",
    },
  },
  {
    id: "period.rounding",
    group: "periods",
    question: "Are durations rounded?",
    raisedBy: [{ uses: timeReads, words: true }],
    // "Rounded to 2 decimals" is about the printed figure, not about the time.
    words:
      /\bround(?:ed|ing|s)?\b(?! to (?:\d+ decimals?|the cent)\b)|\b(?:nearest|quarter[- ]hours?|(?:\d+|five|six|ten|fifteen|thirty)[- ]minute (?:steps|increments|blocks|units))\b/gi,
    scene:
      "Ana has three entries of 20 minutes and 40 seconds each: 1 hour and 2 minutes in all.",
    options: [
      {
        id: "exact",
        label:
          "No rounding. The add-on adds the seconds and rounds only the figure that it prints.",
        example: "The total is 1:02:00, or 1.03 hours.",
      },
      {
        id: "clockify",
        label:
          "The rounding rule of the workspace, as Clockify's reports apply it when rounding is on.",
        example:
          "With the workspace set to round up to 15 minutes, each entry counts 30 minutes and the total is 1:30.",
      },
      {
        id: "custom",
        label: "A rule of the add-on's own, which the reason states.",
        needsReason: true,
        example:
          "With the rule that the total goes to the nearest quarter hour, 1:02 becomes 1:00.",
      },
    ],
    suggestion: {
      choice: "exact",
      reason:
        "The request names no rounding rule, so the add-on shows the time as it was logged.",
    },
  },
  {
    id: "people.viewers",
    group: "people",
    question:
      'Who may see the result or get the message? Who counts as a "manager" or a "team lead"?',
    raisedBy: [
      { uses: [...peopleReads, ...recordReads], pages: true },
      { events: entryEvents, stores: true, pages: true },
      { words: true },
    ],
    words: roleWords,
    scene: peopleScene,
    options: [
      {
        id: "own",
        label: "Every person, for their own records only.",
        example:
          "Ivan sees his own hours. Olga sees only her own hours too, although she owns the workspace.",
      },
      {
        id: "admins-and-own",
        label:
          "The owner and the admins, for all records. Every other person, for their own records.",
        example:
          "Olga and Ana see the hours of all six people. Mark sees his own hours, and not those of Ivan and Lea.",
      },
      {
        id: "admins",
        label: "The owner and the admins, for all records. Nobody else.",
        example:
          "Olga and Ana see the hours of all six people. Mark and Petra are refused, although the request can call them managers.",
      },
      {
        id: "owner",
        label: "The owner of the workspace alone. An admin is refused.",
        added: true,
        example:
          "Olga sees the hours of all six people. Ana is refused, although she is an admin.",
      },
      {
        id: "team-managers",
        label:
          "The owner and the admins, for all records. A team manager, for the people whom they manage.",
        example:
          "Mark sees the hours of Ivan and Lea. Petra manages a project and no people, so she is refused.",
      },
      {
        id: "project-managers",
        label:
          "The owner and the admins, for all records. A project manager, for the projects that they manage.",
        example:
          'Petra sees the hours on "Website" and on no other project. Mark is refused.',
      },
      {
        id: "chosen",
        label:
          "The people whom an admin picks in the add-on, whatever their Clockify role is.",
        example:
          "Ana picks Petra and Lea. Both see the hours of all six people, and Mark is refused.",
      },
      {
        id: "recipients",
        label:
          "The owner and the admins, for all records. Whoever holds a link or gets a message that an admin set up, for what it contains, also a person outside the workspace.",
        example:
          'Ana sends the link for "Website" to the client. The client sees the hours on "Website" and has no Clockify account. Mark has no link, so he is refused.',
      },
      {
        id: "everyone",
        label: "Every person, for all records.",
        example: "Ivan sees the hours of Olga and of everyone else.",
      },
    ],
  },
  {
    id: "people.covered",
    group: "people",
    question: "Whose records does the result contain?",
    raisedBy: [{ uses: [...peopleReads, ...reports], words: true }],
    words: roleWords,
    scene: peopleScene,
    options: [
      {
        id: "everyone",
        label: "The records of every person in the workspace.",
        example: "The result has a line for each of the six people.",
      },
      {
        id: "managed",
        label: "The records of the people whom the viewer manages.",
        example:
          "When Mark looks, the result has a line for Ivan and one for Lea. It has none for Mark himself.",
      },
      {
        id: "admins",
        label: "Only the records of the owner and the admins.",
        example: "The result has a line for Olga and one for Ana.",
      },
      {
        id: "team-managers",
        label: "Only the records of the people who manage other users.",
        example: "The result has one line, for Mark.",
      },
      {
        id: "project-managers",
        label: "Only the records of the people who manage a project.",
        example: "The result has one line, for Petra.",
      },
      {
        id: "chosen",
        label: "The records of the people whom someone picks in the add-on.",
        example:
          "Ana picks Ivan and Petra. The result has a line for each of them.",
      },
    ],
  },
  {
    id: "people.inactiveUsers",
    group: "people",
    question: "Do deactivated users count?",
    raisedBy: [
      // A webhook handler lists people to find the one of its event.
      { uses: peopleLists, outsideWebhooks: true },
      { uses: peopleLists, words: true },
      // A report by person has the time of people who left.
      { uses: reports, words: true },
    ],
    words:
      /\b(?:(?:inactive|deactivated|former|active) (?:users?|people|members?|employees?|colleagues?|staff)|(?:users?|people|members?|employees?|colleagues?|staff|everyone|everybody|anyone) (?:who|that) (?:have |has |had )?left)\b/gi,
    scene:
      "Lea logged 30 hours in March. An admin deactivated her account in April.",
    options: [
      {
        id: "included",
        label: "Deactivated users count like everyone else.",
        example:
          "Lea stays in the lists of people, and her 30 hours stay in the totals for March.",
      },
      {
        id: "active-only",
        label: "Only active users count.",
        example:
          "Lea is not in the lists of people. A total by person for March leaves out her 30 hours.",
      },
    ],
  },
  {
    id: "money.amount",
    group: "money",
    question: "Which amount or rate does the add-on read, show or set?",
    raisedBy: [{ uses: moneyUses, words: true }],
    words: moneyWords,
    scene:
      "Ana logs 10 billable hours on a project. Her billable rate is 50 USD an hour. Her cost rate is 30 USD an hour.",
    options: [
      {
        id: "billable",
        label: "The billable amount or rate: what the client pays.",
        example: "The add-on shows 500 USD.",
      },
      {
        id: "cost",
        label: "The cost amount or rate: what the work costs the company.",
        example: "The add-on shows 300 USD.",
      },
      {
        id: "profit",
        label: "The billable amount minus the cost amount.",
        example: "The add-on shows 200 USD.",
      },
      {
        id: "several",
        label: "More than one of these, each with its own label.",
        example:
          "The add-on shows 500 USD billable and 300 USD cost, each named.",
      },
      {
        id: "none",
        label: "No money. The add-on shows time or other data only.",
        example: "The add-on shows 10 hours and no amount.",
      },
    ],
  },
  {
    id: "money.currency",
    group: "money",
    question:
      "A workspace can bill in more than one currency. Which currency do the amounts have?",
    raisedBy: [{ uses: amountRecords }, { uses: moneyUses, words: true }],
    words: moneyWords,
    scene:
      'The default currency of the workspace is USD. The project "Berlin" bills in EUR. In one week, Ana\'s work is worth 500 USD on other projects and 400 EUR on "Berlin".',
    options: [
      {
        id: "each",
        label: "One total for each currency.",
        example: "The add-on shows 500 USD and 400 EUR.",
      },
      {
        id: "default-only",
        label:
          "Only amounts in the default currency of the workspace. The add-on says that it leaves out the others.",
        example: "The add-on shows 500 USD and leaves out the 400 EUR.",
      },
      {
        id: "single",
        label:
          "Every amount is read as one currency: the default of the workspace, or the one a record names.",
        example:
          "The add-on shows 900 USD. This is correct only in a workspace that has one currency.",
      },
      {
        id: "per-record",
        label:
          "Each amount or rate has the currency of its project or client. The add-on adds none of them up.",
        example:
          'A rate that the add-on shows or sets on "Berlin" is in EUR, and one on another project is in USD.',
      },
      {
        id: "none",
        label: "No money. The add-on shows no amount.",
        example: "The add-on shows hours only.",
      },
    ],
  },
  {
    id: "settings.zero",
    group: "settings",
    question: "Clockify stores an emptied number field as 0. What does 0 do?",
    raisedBy: [{ numberFields: true }],
    scene:
      "An admin sets from how many hours the add-on flags an entry. The admin empties the field, and Clockify stores 0. Then Ana logs 2 hours.",
    options: [
      {
        id: "off",
        label: "0 switches the rule off, and the add-on says so.",
        example:
          "The add-on does not flag Ana's entry. Its page says that no limit is set.",
      },
      {
        id: "value",
        label: "0 is a number like any other.",
        example:
          "Every entry has at least 0 hours, so the add-on flags Ana's entry and all others.",
      },
      {
        id: "custom",
        needsReason: true,
        label:
          "Another rule, or one rule for each field. The reason states it.",
        example:
          "With the rule that 0 stands for the default of 8 hours, the add-on does not flag Ana's entry.",
      },
    ],
  },
  {
    id: "records.archivedProjects",
    group: "records",
    question: "Do archived projects count?",
    raisedBy: [{ uses: ["projects.list"] }, { uses: timeReads, words: true }],
    words: /\b(?:archived?|closed|completed|finished|old|active) projects?\b/gi,
    scene:
      'The project "Website 2025" has 120 logged hours. An admin archived it in December.',
    options: [
      {
        id: "included",
        label: "Archived projects count like active ones.",
        example:
          '"Website 2025" stays in the lists of projects, and its 120 hours stay in the totals.',
      },
      {
        id: "active-only",
        label: "Only active projects count.",
        example:
          '"Website 2025" is not in the lists of projects. A total by project leaves out its 120 hours.',
      },
    ],
  },
  {
    id: "records.deletedEntries",
    group: "records",
    question:
      "What happens to the add-on's own record of a time entry that is deleted or restored in Clockify?",
    raisedBy: [{ events: entryEvents, stores: true }],
    words:
      /\b(?:deleted?|deletes|removed?|removes|restored?|restores|trash)\b/gi,
    scene:
      "The add-on has counted a 3-hour entry of Ana. Ana deletes the entry. The next day an admin restores it.",
    options: [
      {
        id: "follow",
        label:
          "The add-on follows Clockify: a deleted entry leaves its lists and totals, and a restored entry returns.",
        example: "The 3 hours go at the deletion and come back at the restore.",
      },
      {
        id: "keep",
        label:
          "The add-on keeps what it recorded, as a ledger or an audit log does.",
        example:
          "The 3 hours stay in the add-on's record after the deletion. The record can show that the entry was deleted.",
      },
    ],
    suggestion: {
      choice: "follow",
      reason:
        "Clockify holds the entries. The add-on's lists and totals must agree with it.",
    },
  },
  {
    id: "delivery.lostAnswer",
    group: "delivery",
    question:
      "The add-on sends a message to a service outside Clockify, and the answer is lost. Does it send the message again?",
    raisedBy: [
      { jobs: true, sends: true },
      { jobs: true, words: true },
    ],
    // The strict check finds each ctx.deliver without an answer.
    unlisted: true,
    words:
      /\b(?:slack|discord|(?:microsoft|ms) teams|e-?mails?|mails?|sms|webhook (?:url|address)|outgoing webhooks?|zapier|payroll (?:system|service|provider)|notif(?:y|ies|ied|ications?))\b/gi,
    scene:
      "The add-on posts Ana's weekly report to another service. The connection breaks before the answer comes. The service may have the report, or it may not.",
    options: [
      {
        id: "send-again",
        label:
          "Yes. The receiver may get a message twice, with the same ID each time, so that it can drop the second one.",
        example:
          "The report surely arrives when the service works again. If the service had it already and does not look at the ID, Ana's report is there twice.",
      },
      {
        id: "leave",
        label:
          "No. A message may be lost. The add-on shows that it does not know whether the message arrived.",
        example:
          "Ana's report is never there twice. If the service did not get it, a person must notice that and act.",
      },
    ],
  },
  {
    id: "delivery.freeDays",
    group: "delivery",
    question:
      "Does a reminder also go to a person who does not work on that day, such as somebody who works part time?",
    raisedBy: [
      { scheduled: true, sends: true, unread: workingDayReads, words: true },
    ],
    commonWords: true,
    words: /\b(?:remind(?:s|ed|ers?|ing)?|nudg(?:e|es|ed|ing))\b/gi,
    scene:
      "Lea works from Monday to Wednesday. On Thursday the add-on reminds everybody who has not logged time.",
    options: [
      {
        id: "working-days",
        label:
          "No. A handler reads the `workingDays` of each person with `memberProfiles.get`, and nobody hears from the add-on on a free day.",
        example: "Lea gets no message on Thursday.",
      },
      {
        id: "any-day",
        label:
          "Yes, or no such person exists. The reason says why a free day does not matter.",
        example: "Lea gets the message on Thursday, although she is off.",
        needsReason: true,
      },
    ],
  },
  {
    id: "limits.carryOver",
    group: "limits",
    question:
      "What happens to the part of a limit that is left when its period ends?",
    raisedBy: [{ uses: [...timeReads, "balances.update"], words: true }],
    words:
      /\b(?:retainers?|allowances?|roll(?:s|ed|ing)?[- ]?overs?|carr(?:y|ies|ied|ying)(?:[- ]?overs?| (?:\w+ ){0,3}(?:over|forward|to the next))|(?:unused|leftover|left[- ]over) (?:hours|time|days|balances?|budgets?)|(?:mov|pass|go|transfer)(?:e|es|ed|ing)? (?:on )?to the (?:next|following) (?:day|week|month|quarter|year|period|cycle))\b/gi,
    scene:
      "Ana's company sells a client 10 hours for each month, and at most 15 hours may move on. The client uses nothing in January and February, and 30 hours in March.",
    options: [
      {
        id: "lapses",
        label: "It is lost. Each period starts with its own limit.",
        example: "Every month starts with 10 hours. March is 20 hours over.",
      },
      {
        id: "once",
        needsReason: true,
        label:
          "It moves to the next period, and is lost at the end of that one. The reason names the most that can move, and the period whose terms set it.",
        example:
          "February and March start with 20 hours each, because what came from January is lost at the end of February. March is 10 hours over, and April starts with 10.",
      },
      {
        id: "adds-up",
        needsReason: true,
        label:
          "It moves to the next period, and what is left there moves again. The reason names the most that can move, and the period whose terms set it.",
        example:
          "February starts with 20 hours. March starts with 25: its own 10, and the 15 that may move. March is 5 hours over, and April starts with 10.",
      },
      {
        id: "both-ways",
        needsReason: true,
        label:
          "It moves to the next period, and what was used above the limit is taken off the next period. The reason names the most that can move, the period whose terms set it, and whether it can move again.",
        example:
          "When what is left can move again, March starts with 25 hours and is 5 hours over. April then starts with 5 hours.",
      },
    ],
  },
  {
    id: "limits.budget",
    group: "limits",
    question:
      "A project in Clockify can have one budget or a budget for each task, and it says whether expenses and time that is not billable count. Which budget does the add-on follow?",
    raisedBy: [
      {
        uses: ["projects.list", "projects.get", "projects.updateEstimate"],
        noBudget: true,
        words: true,
      },
    ],
    commonWords: true,
    words: /\b(?:budget(?:s|ed)?|estimate[sd]?)\b/gi,
    scene:
      'The project "Website" has a budget of 1,000 USD, and its expenses count. Ana\'s time on it is worth 900 USD, and she adds an expense of 200 USD. The project "Shop" has no budget of its own, but each of its tasks has one.',
    options: [
      {
        id: "as-set",
        label:
          "The budget that Clockify shows, with all options of each project: for the project or for each task, for each month or for all time, and what counts in it.",
        example:
          '"Website" has used 1,100 of 1,000 USD. The add-on watches each task of "Shop".',
      },
      {
        id: "part",
        needsReason: true,
        label:
          "The budget in Clockify, but not all of these options. The reason names what the add-on leaves out, and the add-on says so.",
        example:
          'Without expenses, "Website" has used 900 of 1,000 USD, while Clockify shows 1,100.',
      },
      {
        id: "own",
        label:
          "A budget that people type in the add-on. The one in Clockify does not count.",
        example:
          'Ana types 500 USD for "Website". The add-on compares with these 500 USD, and not with the 1,000 USD in Clockify.',
      },
    ],
    suggestion: {
      choice: "as-set",
      reason:
        "Clockify keeps the budget and these options, so the figures of the add-on must agree with it.",
    },
  },
  {
    id: "period.billable",
    group: "periods",
    question: "Does time count that is not billable?",
    raisedBy: [{ uses: timeReads, words: true }],
    commonWords: true,
    // Not "billable": a request with that word says what counts.
    words:
      /\b(?:billing (?:cycle|period)s?|retainers?|(?:hours|time) (?:used|left|sold|bought)|(?:used|unused|sold|bought|prepaid) hours|(?:clients?|customers?)(?:'s?)? (?:an? |the |their )?(?:\w+ )?(?:reports?|statements?)|(?:reports?|statements?) (?:to|for) (?:\w+ )?(?:clients?|customers?))\b/gi,
    scene:
      "On the project of a client, Ana logs 10 billable hours, and 2 hours that are not billable for a meeting inside the company.",
    options: [
      {
        id: "all",
        label: "Yes. Every entry counts, billable or not.",
        example: "The add-on shows 12 hours.",
      },
      {
        id: "billable-only",
        label: "No. Only billable entries count.",
        example: "The add-on shows 10 hours. The meeting appears nowhere.",
      },
      {
        id: "split",
        label: "Both count, each with a figure of its own.",
        example:
          "The add-on shows 10 billable hours, and 2 hours that are not billable.",
      },
    ],
  },
  {
    id: "period.lateTime",
    group: "periods",
    question:
      "Somebody logs or changes time after its period has ended. Does it still count for that period?",
    raisedBy: [{ scheduled: timeReads, stores: true, words: true }],
    commonWords: true,
    words:
      /\b(?:weekly|monthly|quarterly|yearly|budgets?|retainers?|targets?|cycles?|(?:billing|budget|pay|payroll|reporting) periods?|(?:each|every|by|last|next|this|of the) (?:week|month|quarter(?![- ]?hour)|year)|(?:week|month|quarter|year)-?ends?|payroll|overtime)\b/gi,
    scene:
      "January is over, and the add-on has 40 hours for Ana. On 5 February Ana logs 3 more hours for 30 January.",
    options: [
      {
        id: "follow",
        label: "Yes, at any time. The figures of a period that is over change.",
        example:
          "January goes from 40 to 43 hours. When the 3 hours pass a limit for January, the add-on reports that in February.",
      },
      {
        id: "days",
        needsReason: true,
        label: "Yes, for some days after the end. The reason names how many.",
        example:
          "With 7 days, January goes to 43 hours. An entry for January that Ana logs on 10 February changes nothing.",
      },
      {
        id: "closed",
        label: "No. What the add-on had at the end of the period stays.",
        example:
          "January stays at 40 hours in the add-on, while Clockify shows 43.",
      },
    ],
  },
  {
    id: "settings.change",
    group: "settings",
    question:
      "Somebody changes a setting of the add-on. What does that do to a period that is over, and to a message that waits?",
    raisedBy: [
      { scheduled: true, stores: true, saves: true },
      { sends: true, jobs: true, saves: true },
    ],
    scene:
      "The add-on sends the hours of each month on the 3rd of the next one. On 1 February Ana changes the time zone, the limit and the address. The message for January waits, and the one for December has been sent.",
    options: [
      {
        id: "later-only",
        label:
          "Nothing. A new setting counts for what begins after the change.",
        example:
          "The message for January goes to the old address, with the old zone and limit. The one for February is the first with the new settings.",
      },
      {
        id: "waiting-too",
        label:
          "What is not finished or sent yet follows the new setting. What was sent stays.",
        example:
          "The message for January goes to the new address, with the new zone and limit. Nothing changes for December.",
      },
      {
        id: "everything",
        label:
          "The add-on works everything out again, also what it has shown or sent.",
        example:
          "January and December both follow the new zone and limit, so figures that people have seen change.",
      },
      {
        id: "custom",
        needsReason: true,
        label: "One rule for each setting. The reason states them.",
        example:
          "With the rule that an address counts at once and a zone from the next month, the message for January goes to the new address, with the old zone.",
      },
    ],
  },
  {
    id: "records.handEdits",
    group: "records",
    question:
      "The add-on writes a value that people can change in Clockify too. What happens to one that somebody set by hand?",
    raisedBy: [
      { unattended: sharedValues },
      {
        uses: ["timeEntries.update", "timeEntries.updateForUser"],
        words: true,
      },
    ],
    commonWords: true,
    words:
      /\b(?:(?:by|per) hand|manual(?:ly)?|overwrit(?:e|es|ing|ten)|overrid(?:e|es|ing|den)|(?:edited|changed|moved|deleted) in (?:clockify|the calendar)|(?:keep|stay)s? (?:\w+ )?in sync|sync(?:s|ed|ing|hroni[sz]e[sd]?)?)\b/gi,
    scene:
      'The add-on sets a rate of 50 USD on the project "Website". Then Ana sets 60 USD there in Clockify.',
    options: [
      {
        id: "keep",
        label: "It stays, and the add-on shows it.",
        example:
          'The rate stays 60 USD. The page of the add-on says that "Website" has a rate of its own.',
      },
      {
        id: "overwrite",
        label:
          "The add-on writes its own value again, and shows what it replaced.",
        example:
          "The rate goes back to 50 USD. The page of the add-on says that it was 60 USD.",
      },
      {
        id: "ask",
        label: "It stays until a person decides in the add-on.",
        example:
          "The rate stays 60 USD. The add-on asks Ana whether it may set 50 USD again.",
      },
    ],
  },
  {
    id: "money.rateSince",
    group: "money",
    question: "From which day does a new rate count?",
    raisedBy: [
      { uses: rateWrites },
      { uses: ["projects.update"], words: true },
    ],
    commonWords: true,
    words:
      /\b(?:(?:hourly|billable|billing|cost|pay|labou?r|new|our|their|(?:client|project|task|user|member|person|employee|contractor)(?:'s)?) rates?(?![- ]limit))\b/gi,
    scene:
      "Ana's rate on a project is 50 USD an hour. She logs 10 hours in January. On 1 February the add-on sets 60 USD.",
    options: [
      {
        id: "from-now",
        label:
          "From the moment of the change. Time that is already logged and started earlier keeps its rate.",
        example:
          "The 10 hours of January stay worth 500 USD. The hours that Ana logged on the morning of 1 February stay at 50 USD too, if the add-on sends the moment of the change. Without the moment, Clockify changes the whole day of the change, counted in UTC.",
      },
      {
        id: "from-date",
        label: "From a day that somebody picks: today or a day in the past.",
        example:
          "With 16 January as the day, the hours that Ana has logged since then are worth 60 USD each. The hours before it stay at 50 USD. Hours that she adds later are worth 60 USD, also for a day before 16 January.",
      },
      {
        id: "always",
        label: "From the beginning, also for time that is already logged.",
        example:
          "The 10 hours of January are worth 600 USD, although an invoice can say 500.",
      },
    ],
  },
  {
    id: "records.balance",
    group: "records",
    question: "What does a figure for a time-off balance mean?",
    raisedBy: [{ uses: ["balances.update"] }],
    scene: "Ana has 5 days left. The figure for her is 3.",
    options: [
      {
        id: "replace",
        label: "It is her new balance.",
        example:
          "Ana has 3 days left. When the same figure comes again, she still has 3.",
      },
      {
        id: "add",
        label: "It is added to the balance that she has.",
        example:
          "Ana has 8 days left. When the same figure comes again, she has 11.",
      },
    ],
  },
  {
    id: "records.duplicates",
    group: "records",
    question: "When is a record a duplicate of another one?",
    raisedBy: [
      {
        uses: [
          ...recordCreates,
          "timeEntries.delete",
          "timeEntries.deleteMany",
        ],
        words: true,
      },
    ],
    words:
      /\b(?:duplicat(?:es?|ed|ion)|(?:imported|booked|entered|logged|saved|created) twice|same (?:time )?(?:entry|entries|expense|record|row)s? (?:twice|again)|already (?:there|exists?|imported))\b/gi,
    scene:
      'Ana has two bus tickets of 3 EUR on the same day. One has the note "Airport", and the other has no note.',
    options: [
      {
        id: "all-fields",
        label: "When all the fields that the add-on shows or writes are equal.",
        example:
          "Both tickets count, because the notes differ. With equal notes, the second one is a duplicate.",
      },
      {
        id: "fields",
        needsReason: true,
        label: "When the fields that the reason names are equal.",
        example:
          "With person, day and amount, the second ticket is a duplicate, although its note differs.",
      },
      {
        id: "source",
        label:
          "When both come from the same line, event or ID of the source, whatever their fields are.",
        example:
          "Both tickets count, because they are two lines of the file. When the same file comes again, neither comes in twice.",
      },
    ],
  },
  {
    id: "records.undo",
    group: "records",
    question:
      "Somebody changed a record in Clockify after the add-on wrote it. What does taking back do with it?",
    raisedBy: [{ uses: recordWrites, words: true }],
    words:
      /\b(?:undo(?:es|ne|ing)?|tak(?:e|es|en|ing) (?:\w+ ){0,3}back|roll(?:s|ed|ing)? ?back|revert(?:s|ed|ing)?)\b/gi,
    scene:
      "The add-on writes an expense of 30 EUR for Ana. Ana corrects it to 35 EUR in Clockify. Then an admin takes the import back.",
    options: [
      {
        id: "keep",
        label: "It stays, and the add-on says so.",
        example:
          "The expense of 35 EUR stays. The add-on lists it as not taken back.",
      },
      {
        id: "remove",
        label: "It is taken back like the others.",
        example: "The expense is gone, and Ana's correction with it.",
      },
      {
        id: "ask",
        label: "A person decides for each one.",
        example:
          "The add-on shows the expense with both amounts. The admin keeps it or takes it back.",
      },
    ],
  },
  {
    id: "request.measure",
    group: "request",
    question:
      "The request has a word without a measure. Which figure or rule does the word stand for?",
    raisedBy: [{ words: true, unmeasured: true }],
    // Without such a word there is nothing to ask.
    unlisted: true,
    commonWords: true,
    words:
      /\b(?:(?:far|much|way|well) (?:below|above|under|over|behind|ahead|beyond)|(?:too|very|unusually|suspiciously|abnormally|extremely) (?:long|short|late|early|high|low|many|much|few|little|large|big|often|old)|forgotten|(?:normal|usual|regular|standard|typical) (?:working |work |business )?(?:day|week|hours|shift)s?|suspicious(?:ly)?|unusual(?:ly)?|abnormal(?:ly)?|excessive(?:ly)?|recent(?:ly)?|for a (?:long )?while|for a long time|(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|in the|every|each) (?:morning|afternoon|evening)s?|(?:nearly|almost) (?:used|full|reached|empty|over))\b/gi,
    scene:
      'A request asks for a message when somebody is "far below" the target. Ana has a target of 40 hours, and logs 33.',
    options: [
      {
        id: "setting",
        needsReason: true,
        label:
          "A figure that people set in the add-on. The reason names the word, and the figure at the start.",
        example:
          "It starts at 75%. Ana has 82%, so there is no message. When an admin sets 90%, there is one.",
      },
      {
        id: "fixed",
        needsReason: true,
        label:
          "A figure in the code. The reason names the word and the figure.",
        example:
          "With 90% in the code there is a message about Ana. Only a new version of the add-on changes that.",
      },
      {
        id: "clockify",
        needsReason: true,
        label:
          "A figure that Clockify has. The reason names the word and the field.",
        example:
          'A "normal working day" is then the daily capacity in the profile of each person: 7 hours for Ana, and 8 for Mark.',
      },
    ],
  },
]);

const byId = new Map(decisionPoints.map((point) => [point.id, point]));
const quoted = (value) => "`" + value + "`";
const list = (items) =>
  new Intl.ListFormat("en-GB", { type: "conjunction" }).format(items);

/** Refuse a `decisions` block that names an unknown point or choice, or whose choice lacks the reason that it needs. */
export function checkDecisions(decisions) {
  for (const [id, entry] of Object.entries(decisions ?? {})) {
    const point = byId.get(id);
    const item = `$.decisions.${id}`;
    if (!point)
      refuse(
        "E_SPEC_SCHEMA",
        item,
        `Unknown decision. The decisions are ${[...byId.keys()].join(", ")}.`,
      );
    const chosen = point.options.find((option) => option.id === entry.choice);
    if (!chosen)
      refuse(
        "E_SPEC_SCHEMA",
        item + ".choice",
        `Expected one of ${point.options.map((option) => option.id).join(", ")}.`,
      );
    if (entry.reason !== undefined && !givesReason(entry.reason))
      refuse(
        "E_SPEC_SCHEMA",
        item + ".reason",
        "Write the reason in words of your own, or leave the field out.",
      );
    if (chosen.needsReason && entry.reason === undefined)
      refuse(
        "E_SPEC_SCHEMA",
        item + ".reason",
        `${quoted(entry.choice)} needs a reason that states the rule.`,
      );
  }
}

/** Refuse a runtime and a store that the recorded answer to `hosting.platform` does not name. */
export function checkPlatform({ runtime, store, decisions }) {
  const choice = decisions?.["hosting.platform"]?.choice;
  if (!choice || choice === `${runtime}-${store}`) return;
  const [wantedRuntime, wantedStore] = choice.split("-");
  refuse(
    "E_DECISION_CONTRADICTED",
    "$.decisions.hosting.platform",
    `The answer is ${quoted(choice)}, and the spec has the runtime ${quoted(runtime)} with the store ${quoted(store)}. Set ${quoted("runtime")} to ${quoted(wantedRuntime)} and ${quoted("store")} to ${quoted(wantedStore)}, or correct the answer.`,
  );
}

/** Refuse a question of the add-on's own whose choice is not one of its options. */
export function checkQuestions(questions) {
  for (const [id, { options, choice }] of Object.entries(questions ?? {}))
    if (!Object.hasOwn(options, choice))
      refuse(
        "E_SPEC_SCHEMA",
        `$.questions.${id}.choice`,
        `Expected one of ${Object.keys(options).join(", ")}.`,
      );
}

const calls = (slots, operations) =>
  operations.flatMap((operation) => {
    const callers = slots
      .filter((slot) => slot.uses.includes(operation))
      .map((slot) => quoted(slot.id));
    return callers.length
      ? [
          `${list(callers)} ${callers.length > 1 ? "call" : "calls"} ${quoted(operation)}`,
        ]
      : [];
  });

/** A slot without the read that `stopTimer` makes before it stops the timer of a person. */
const withoutStop = (slot) =>
  slot.uses.includes("timeEntries.updateForUser")
    ? {
        ...slot,
        uses: slot.uses.filter(
          (operation) => operation !== "timeEntries.listForUser",
        ),
      }
    : slot;

/** Whether the add-on keeps the time entries in a table that the kit fills. */
const hasProjection = (spec) => Object.keys(spec.projections ?? {}).length > 0;

/**
 * The jobs that work with data of Clockify on a schedule. One that only wakes up another job, as after a restart, calls
 * nothing. A read of a projection calls nothing either, so with one each job counts.
 */
const scheduledJobs = (spec, slots) =>
  slots.filter(
    ({ type, id, uses }) =>
      type === "Job" &&
      spec.jobs[id.slice("jobs.".length)].every &&
      (uses.length || hasProjection(spec)),
  );
/** The handlers that run without a person because time entries changed, or an hour passed. */
const unattendedTypes = [
  "Webhook",
  "ProjectionChanged",
  "ProjectionReconciled",
];

/** The inputs of a view or an action that a test accepts, by slot. */
const inputs = (slots, accepts) =>
  slots.flatMap((slot) => {
    const names = ["query", "body"].flatMap((part) =>
      Object.entries(slot.descriptor?.[part] ?? {})
        .filter(([name, type]) => accepts(name, type))
        .map(([name]) => quoted(name)),
    );
    return names.length ? [`${quoted(slot.id)} takes ${list(names)}`] : [];
  });

/** The IDs of the number fields that people can change in the form that Clockify shows. */
const numberSettings = ({ settings }) =>
  (settings?.kind === "managed" ? settingFields(settings) : [])
    .filter(({ field }) => field.type === "NUMBER" && !field.readOnly)
    .map(({ field }) => field.id);

/**
 * Each condition of a rule: the parts of the spec that meet it, as short phrases for the reviewer. An
 * empty list means that the condition does not hold. `words` is not here: it reads the request.
 */
const conditions = {
  platform: (_, { spec, request }) => {
    const named = products.filter(
      ({ spelled, used }) => spelled.test(request) && !used(spec),
    );
    return named.length
      ? [
          `the request names ${list(named.map(({ name }) => name))}, and the spec has the runtime ${quoted(spec.runtime)} with the store ${quoted(spec.store)}`,
        ]
      : [];
  },
  // A projection lists people only to read the entries of each, as a webhook does to find the one of its event. A
  // handler that stops a timer lists the entries of its person to find the timer again, not to read a period.
  uses: (operations, { slots, kept }, { outsideWebhooks, outsideStops }) =>
    calls(
      outsideWebhooks
        ? slots.filter(({ type }) => type !== "Webhook")
        : outsideStops
          ? [...slots.map(withoutStop), ...kept]
          : [...slots, ...kept],
      operations,
    ),
  events: (wanted, { spec, kept }) => [
    ...Object.entries(spec.webhooks ?? {}).flatMap(([id, hook]) => {
      const events = [hook.events]
        .flat()
        .filter((event) => wanted.includes(event));
      return events.length
        ? [`${quoted("webhooks." + id)} receives ${list(events)}`]
        : [];
    }),
    ...(wanted.includes("TIME_ENTRY_UPDATED")
      ? kept.map(({ id }) => `${quoted(id)} follows time entries`)
      : []),
  ],
  dates: (_, { slots }) =>
    inputs(slots, (_name, type) => /^date\??$/.test(type)),
  weeks: (_, { slots }) => [
    ...slots
      .filter(({ id }) => /week/i.test(id))
      .map(({ id }) => `the spec names ${quoted(id)}`),
    ...inputs(slots, (name) => /week/i.test(name)),
  ],
  stores: (_, { spec, kept }) => [
    ...(spec.migrations?.length ? ["the add-on has tables of its own"] : []),
    ...kept.map(({ id }) => `${quoted(id)} is a table of the add-on`),
  ],
  // A view answers whoever may call it, with or without a page.
  pages: (_, { spec }) =>
    Object.entries({ components: "a page", links: "links", views: "a view" })
      .filter(([kind]) => Object.keys(spec[kind] ?? {}).length)
      .map(([, name]) => `the add-on has ${name}`),
  jobs: (_, { spec, kept }) => [
    ...Object.keys(spec.jobs ?? {}).map((id) => `${quoted("jobs." + id)} runs`),
    ...kept.map(({ id }) => `${quoted(id)} has an hourly job`),
  ],
  numberFields: (_, { spec }) => {
    const ids = numberSettings(spec).map(quoted);
    return ids.length
      ? [
          `the setting${ids.length > 1 ? "s" : ""} ${list(ids)} ${ids.length > 1 ? "take" : "takes"} a number`,
        ]
      : [];
  },
  // A budget that somebody types in the add-on, or hands over to a view, is the one that counts.
  noBudget: (_, { spec, slots }) => {
    const budget =
      /(?:budget|estimate)(?:amount|hours|minutes|seconds|cents)?$/i;
    return numberSettings(spec).some((id) => budget.test(id)) ||
      inputs(
        slots,
        (name, type) => budget.test(name) && !type.startsWith("boolean"),
      ).length
      ? []
      : ["no setting and no input of the spec is a budget"];
  },
  // A number field of the settings form is the measure, and the proposal shows it.
  unmeasured: (_, facts) =>
    conditions.numberFields(true, facts).length
      ? []
      : ["no number setting of the spec gives the figure"],
  // A job on a schedule can also read the entries from a projection. The projection alone finishes no period.
  scheduled: (operations, { spec, slots, kept }) => {
    const jobs = scheduledJobs(spec, slots);
    return operations === true
      ? jobs.map(({ id }) => `${quoted(id)} runs on a schedule`)
      : calls(jobs.length ? [...jobs, ...kept] : [], operations);
  },
  unattended: (operations, { spec, slots }) =>
    calls(
      [
        ...slots.filter(({ type }) => unattendedTypes.includes(type)),
        ...scheduledJobs(spec, slots),
      ],
      operations,
    ),
  // A service that the add-on also reads can get no more than the request of that read. There a word decides.
  sends: (_, { spec }) =>
    Object.entries(spec.outside ?? {})
      .filter(([, { sends, reads }]) => sends?.length && !reads?.length)
      .map(([id]) => `the add-on sends data to ${quoted("outside." + id)}`),
  unread: (operations, { slots }) =>
    calls(slots, operations).length
      ? []
      : [`no handler calls ${quoted(operations[0])}`],
  saves: (_, { spec, slots }) => [
    ...(spec.settings ? ["the add-on has settings"] : []),
    ...slots
      .filter(({ type, start }) => type === "Action" && !start)
      .map(({ id }) => `${quoted(id)} changes data of the add-on`),
  ],
};

/** What the spec says about a point: the reasons that it applies, and those that need a word of the request. */
function reasons(point, facts) {
  const spec = { raised: new Set(), withWord: new Set() };
  for (const rule of point.raisedBy) {
    const met = Object.keys(rule)
      .filter((name) => Object.hasOwn(conditions, name))
      .map((name) => conditions[name](rule[name], facts, rule));
    if (met.some((phrases) => !phrases.length)) continue;
    for (const phrase of met.flat())
      spec[rule.words ? "withWord" : "raised"].add(phrase);
  }
  return { raised: [...spec.raised], withWord: [...spec.withWord] };
}

/** The words of the request that touch a point, each once, as the request spells it first. */
function hintsIn(point, request) {
  const seen = new Map();
  for (const [word] of point.words ? request.matchAll(point.words) : [])
    if (!seen.has(word.toLowerCase())) seen.set(word.toLowerCase(), word);
  return [...seen.values()];
}

/**
 * Where each decision stands for a compiled spec and its request. A point is `required` when one of its rules holds,
 * and `open` when it is required and the spec's `decisions` block has no entry for it. It is `unasked` when
 * only the word in the request is missing: the spec has the part for it, or a rule needs nothing but the word.
 * An entry with `by: "open"` says what the code does while nobody has decided, so it is `open` too. The questions
 * of the add-on's own follow the decisions.
 */
export function decisionsOf(spec, { slots, kept }, request = "") {
  const known = decisionPoints.map((point) => {
    const { raised, withWord } = reasons(point, { spec, slots, kept, request });
    const hints = hintsIn(point, request);
    const lacksWord =
      withWord.length > 0 ||
      point.raisedBy.some((rule) => Object.keys(rule).join() === "words");
    const byWord = hints.length > 0 && lacksWord;
    const triggers = [...new Set([...raised, ...(byWord ? withWord : [])])];
    const required = raised.length > 0 || byWord;
    const entry = spec.decisions?.[point.id];
    return {
      point,
      triggers,
      hints,
      required,
      ...(entry && { entry }),
      open: entry ? entry.by === "open" : required,
      unasked: !required && !entry && lacksWord && !point.unlisted,
    };
  });
  const own = Object.entries(spec.questions ?? {}).map(
    ([id, { question, options, ...entry }]) => ({
      point: {
        id: `questions.${id}`,
        question,
        options: Object.entries(options).map(([option, label]) => ({
          id: option,
          label,
        })),
      },
      triggers: ["the spec asks it"],
      hints: [],
      required: true,
      entry,
      open: entry.by === "open",
      unasked: false,
    }),
  );
  return [...known, ...own];
}

/** The asked and the recorded decisions as plain data, for a report. */
export function summarizeDecisions(states) {
  return states
    .filter(({ required, entry }) => required || entry)
    .map(({ point, triggers: asked, required, open, entry }) => ({
      id: point.id,
      question: point.question,
      required,
      open,
      triggers: asked,
      ...entry,
    }));
}

const entryLine = (id, choice, by, reason) =>
  `"${id}": { "choice": "${choice}", "by": "${by}"${reason ? `, "reason": ${JSON.stringify(reason)}` : ""} }`;

const said = (hints) =>
  `the request says ${list(hints.map((word) => `"${word}"`))}`;

/** Why a question is asked, or why its answer is on record. */
function why({ triggers, hints, required }) {
  if (!required) return "Recorded by choice: nothing asks this question.";
  return `Asked because ${[...triggers, ...(hints.length ? [said(hints)] : [])].join("; ")}.`;
}

/** The questions that were not asked, by ID, for the output of the commands. */
export const unaskedDecisions = (states) =>
  states
    .filter(({ unasked }) => unasked)
    .map(({ point: { id, question } }) => ({ id, question }));

/** The lines to write in addon.spec.json to answer one point. */
export function decisionEdit({ id, options, suggestion }) {
  if (id.startsWith("questions."))
    return [
      `In ${id}, set "choice" to the answer and "by" to "answered". Change the code when the answer is another option.`,
      `When you choose for the requester, set "by" to "defaulted" and write a "reason".`,
    ];
  const choices = `<${options.map((option) => option.id).join(" | ")}>`;
  return [
    `When the requester answered: ${entryLine(id, choices, "answered")}`,
    ...options
      .filter(({ needsReason }) => needsReason)
      .map(
        (option) =>
          `When the answer is ${option.id}, state the rule: ${entryLine(id, option.id, "answered", "<the rule>")}`,
      ),
    suggestion
      ? `To take the usual default: ${entryLine(id, suggestion.choice, "defaulted", suggestion.reason)}`
      : `When you choose for the requester: ${entryLine(id, choices, "defaulted", "<why this reading>")}`,
  ];
}

/** An option as the reader sees it: its meaning, with an example for a known point. */
const meaning = ({ label, example }) => [label, example].join(" ").trim();

/** One open question as plain text: why it is asked, the example, each option and the spec edit. */
export function describeOpenDecision(state) {
  const { point, entry } = state;
  return [
    `${point.id}: ${point.question}`,
    `  ${why(state)}`,
    ...(entry ? [`  The code follows ${entry.choice} now.`] : []),
    ...(point.scene ? [`  Example: ${point.scene}`] : []),
    ...point.options.map((option) => `  - ${option.id}: ${meaning(option)}`),
    point.scene
      ? `  Write one of these in "decisions" in addon.spec.json:`
      : "  In addon.spec.json:",
    ...decisionEdit(point).map((line) => `    ${line}`),
  ].join("\n");
}

/** The Decisions section of the proposal: each asked or recorded question with its example and its answer. */
export function renderDecisions(states) {
  const shown = states.filter(({ required, entry }) => required || entry);
  const unasked = states.filter((state) => state.unasked);
  const lines = shown.length
    ? [
        "Each question below has more than one valid reading of the request, and no test can tell which one the requester means. The answers are in `decisions` in `addon.spec.json`, and this approval covers them.",
      ]
    : ["Nothing in the spec or the request raises one of the known questions."];
  for (const state of shown) {
    const { point, entry, open } = state;
    lines.push(
      "",
      `### ${quoted(point.id)}: ${point.question}`,
      "",
      why(state),
      "",
      open
        ? `**OPEN: no answer yet.** ${entry ? `The code follows ${quoted(entry.choice)} now${entry.reason ? `: ${entry.reason}` : "."} The approval is refused until a person decides.` : "The approval is refused until `decisions` has one."}`
        : entry.by === "answered"
          ? `**Answer: ${quoted(entry.choice)}, given by the requester.**${entry.reason ? ` ${entry.reason}` : ""}`
          : `**Answer: ${quoted(entry.choice)}, a default that the requester did not give.** Reason: ${entry.reason}`,
      "",
      ...(point.scene ? [`Example: ${point.scene}`, ""] : []),
      // A person approved some proposals before an `added` option was there. Their text stays, so the approval does too.
      ...point.options
        .filter(({ id, added }) => !added || open || entry.choice === id)
        .map(
          (option) =>
            `- ${quoted(option.id)}${entry?.choice === option.id ? (open ? " (the code now)" : " (chosen)") : ""}: ${meaning(option)}`,
        ),
    );
    if (open)
      lines.push(
        "",
        ...(point.scene
          ? [
              "To answer, write one of these in `decisions`:",
              "",
              ...decisionEdit(point).map((line) => `- ${quoted(line)}`),
            ]
          : decisionEdit(point).map((line) => `- ${line}`)),
      );
  }
  if (unasked.length)
    lines.push(
      "",
      "### Not asked",
      "",
      "Only a word in the request is missing for these questions. If the add-on does one of these things, or if the request is not in English, record the answer in `decisions`.",
      "",
      ...unasked.map(({ point }) => `- ${quoted(point.id)}: ${point.question}`),
    );
  return lines;
}

/** Where the recorded viewers and the access levels of the same spec contradict each other. */
function viewerRisks(choice, spec) {
  const pages = [
    ...Object.entries(spec.components ?? {}).flatMap(([id, page]) => [
      { id: `components.${id}`, ...page },
      ...Object.entries(page.views ?? {}).map(([view, route]) => ({
        id: `components.${id}.views.${view}`,
        ...route,
        // A view of a page for admins is for admins too.
        ...(page.accessLevel === "ADMINS" && { accessLevel: "ADMINS" }),
      })),
    ]),
    ...Object.entries(spec.views ?? {}).map(([id, view]) => ({
      id: `views.${id}`,
      ...view,
    })),
  ];
  const links = Object.keys(spec.links ?? {});
  const forEveryone = pages.filter((page) => page.accessLevel !== "ADMINS");
  const recorded = `${quoted("people.viewers")} is ${quoted(choice)}`;
  const names = (ids) => list(ids.map(quoted));
  if (["admins", "owner", "recipients"].includes(choice)) {
    const found = [];
    // A page without views shows the add-on's own records without an operation in its uses.
    const keeps = spec.migrations?.length || hasProjection(spec);
    const reading = forEveryone.filter(
      (page) => page.uses?.length || (keeps && !page.views),
    );
    if (reading.length)
      found.push(
        `${recorded}, but every person can open ${names(reading.map(({ id }) => id))}. Set accessLevel ADMINS there, or correct the decision.`,
      );
    if (choice !== "recipients" && links.length)
      found.push(
        `${recorded}, but whoever holds the link ${names(links.map((id) => "links." + id))} sees what it shows. The choice for that is ${quoted("recipients")}.`,
      );
    return found;
  }
  return pages.length && !forEveryone.length && !links.length
    ? [
        `${recorded}, but only admins can open the pages and views of the add-on. The other people see a result only if the add-on sends it to them.`,
      ]
    : [];
}

/** Risks that the decisions show: words of the request that no question covers, and answers the spec cannot keep. */
export function decisionRisks(states, spec) {
  const viewers = spec.decisions?.["people.viewers"]?.choice;
  const found = viewers ? viewerRisks(viewers, spec) : [];
  for (const { point, hints, required, entry } of states)
    if (!required && !entry && hints.length && !point.commonWords)
      found.push(
        `T${said(hints).slice(1)}, but no part of the spec raises ${quoted(point.id)} (${point.question}). If the add-on does this with its own stored records, record the answer in ${quoted("decisions")}.`,
      );
  const free = states.find(({ point }) => point.id === "delivery.freeDays");
  if (free?.required && free.entry?.choice === "working-days")
    found.push(
      `${quoted("delivery.freeDays")} is ${quoted("working-days")}, but no handler calls ${quoted(workingDayReads[0])}. The add-on then cannot know who works part time, and reminds them on a free day.`,
    );
  const deleted = states.find(
    ({ point }) => point.id === "records.deletedEntries",
  );
  // A projection removes a deleted entry and takes a restored one back.
  if (deleted?.entry?.choice === "follow" && !spec.projections) {
    const events = new Set(
      Object.values(spec.webhooks ?? {}).flatMap((hook) =>
        [hook.events].flat(),
      ),
    );
    // An undone deletion sends both of the last two, with the old ID.
    const missing = [
      ["TIME_ENTRY_DELETED"],
      ["TIME_ENTRY_RESTORED", "NEW_TIME_ENTRY"],
    ].flatMap((either) =>
      either.some((event) => events.has(event)) ? [] : either[0],
    );
    if (missing.length)
      found.push(
        `${quoted("records.deletedEntries")} is ${quoted("follow")}, but no webhook receives ${list(missing)}. The add-on then learns of that change only when a handler reads the entries again.`,
      );
  }
  return found;
}
