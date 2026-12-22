/** Twelve requests as people write them, with the shape that each one asks for. */
export const shapeRequests: readonly (readonly [request: string, shape?: string])[] = [
  [
    "People in our company save overlapping time entries, and sometimes the same entry twice, and nobody notices before payroll. Build an add-on that finds each person's overlapping and duplicate entries and shows them on a page. For each pair the user picks trim, merge or delete, and nothing changes before the user confirms.",
    "bulk-fix",
  ],
  [
    "Timers run all night because people forget them. Build an add-on with rules for the whole workspace: after so many hours a running timer is reported to the person's manager, and after a cut-off it is stopped for everybody, whichever app they started it in. The stopped entry must end at the cut-off time, not at the moment when the add-on noticed it. An admin sets the rules on a settings page.",
  ],
  [
    "We want weekly hour targets for people and for projects, and a message in our Slack or Microsoft Teams channel when somebody is far below the target or when a project passes it. The targets are kept in the add-on, and an admin connects each target with a channel.",
    "threshold-alert",
  ],
  [
    "Our labour law allows at most 10 hours a day and 48 hours a week, asks for 11 hours of rest between two working days, and for a break of 30 minutes after 6 hours of work. Build an add-on that checks everybody's time entries against such rules and shows the violations by person and day. The limits differ from country to country, so an admin sets them.",
  ],
  [
    "We sell retainers: a client buys a number of hours for each month, and unused hours move to the next month, up to a limit. Build an add-on that shows for each client the hours used, the hours left and the history by month, and a page that we can send to the client and that needs no Clockify login.",
  ],
  [
    "When a project has used its whole budget, people keep tracking time on it. Build an add-on that warns the project's manager at percentages that we choose, also when one large entry jumps over several of them, that warns again at every further 10% above the budget, and that archives the project at 100% if we switched that on for the project.",
    "threshold-alert",
  ],
  [
    "Send our clients a time report by email in a cycle that we choose, for example from the 15th to the 14th of the next month. The receivers have no Clockify account. We need a list of receivers for each report, a preview, and a log of what was sent and what failed.",
  ],
  [
    "Bring my calendar into Clockify: rules with keywords decide the project and the tags of an event, I check a whole day or week and accept it in one go, and an all-day event becomes a normal working day. An event that was moved in the calendar must not be there twice.",
  ],
  [
    "On Monday morning, remind everybody who has not submitted last week's timesheet. On Wednesday, remind the managers who still have timesheets to approve. We use Slack. Nobody should get a reminder on a day off, and an admin can switch single people off.",
  ],
  [
    "Our projects need different things on a time entry: some need a ticket number in the description, some a tag, some a task, and some allow at most 4 hours in one entry. Build an add-on in which an admin sets the rules for each project. It marks the entries that break a rule with a tag and shows them on a page until somebody has fixed them.",
  ],
  [
    "We move to Clockify from another tool, and its CSV import does not take everything. Build an add-on with an upload page for expenses, for time-off balances and for changed hourly rates of people who are already in the workspace. It shows a preview with errors and duplicates first, imports only after we confirm, and can take an import back.",
    "import",
  ],
  [
    "Our prices depend on the client and not on the project. Build an add-on in which we set hourly rates for a client, for everybody or for single people, and which puts them on all projects of this client, also on projects that are created later or that move to another client. It must not overwrite a rate that somebody set by hand without telling us.",
  ],
];
