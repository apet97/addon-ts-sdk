/** The kit and SDK helpers that get a planted bug, and what a developer checks when no test notices it. */

const define = "@apet97/clockify-addon-sdk/define";
const dates = "@apet97/clockify115-sdk/dates";
const iter = "@apet97/clockify115-sdk/iter";

const periodBugs = ["day", "week", "utc"];
const entryBugs = [
  "day",
  "week",
  "utc",
  "page",
  "running",
  "end",
  "start",
  "user",
];

/** The helpers that read time entries. The runtime can hand the add-on an entry that no test has. */
export const entryReaders = new Set([
  "timeEntriesIn",
  "entriesStartingIn",
  "entriesInPeriod",
]);

/** The bugs that each helper can have, by the module that exports it. */
export const helperBugs = {
  [define]: {
    dayWindow: periodBugs,
    timeEntriesIn: entryBugs,
    listAll: ["page"],
    forEachRecord: ["page"],
    projectNames: ["page"],
    userNames: ["page"],
    entryHours: ["zero"],
    entryMilliseconds: ["zero"],
    billableAmount: ["zero"],
    clockHourIn: ["day", "utc"],
    parseTime: ["utc"],
    viewerCalendar: ["utc"],
    workedDays: ["utc", "page"],
    workShifts: ["page"],
    parseCsv: ["page"],
    planImport: ["page"],
    projectManagers: ["page"],
    teamManagers: ["page"],
  },
  [dates]: {
    startOfDayIn: periodBugs,
    dayIn: ["day", "utc"],
    localInstant: ["utc"],
    localPeriod: periodBugs,
    // A `periodStart` one day early often names the same week for Clockify, and it is the same text in every time zone.
    approvalPeriod: ["week"],
    coveredApprovalPeriod: ["week"],
    entriesStartingIn: entryBugs,
    entriesInPeriod: entryBugs,
  },
  [iter]: { iterAll: ["page"], iterPages: ["page"] },
};

const declares = "It declares a part of the add-on and gives no data.";
const carries = "It carries a value that the add-on made, unchanged.";
const instant =
  "It turns text into an instant or a day. It reads no records and no zone.";
const single =
  "It gives one record, which has no end to lose, no period and no 0.";
const outside = "Tests and tools call it. The code of an add-on does not.";

/** The functions of the same modules that get no bug, and why. A function is in exactly one of the two lists. */
export const helpersWithoutBug = {
  [define]: {
    AddonDefinitionError: carries,
    HttpError: carries,
    OutsideAddressError: carries,
    action: declares,
    checkbox: declares,
    csv: carries,
    currentRecord: single,
    dayOff:
      "It compares a day with lists that the add-on read. Their bugs are tried where the add-on makes the day and reads the lists.",
    defineAddon:
      'It gets the bug "deletes" when the add-on receives delete events.',
    defineProjection:
      'The bug "deletes" of defineAddon also takes the delete events from a projection.',
    deliveredEntry: single,
    distinctNames:
      "It names the people of a list that the add-on read. A lost end is tried where the list is read.",
    dropdown: declares,
    dropdownMultiple: declares,
    entryFingerprint:
      "It gives one text for one entry, which has no end to lose, no period and no 0.",
    group: declares,
    handlersFor: declares,
    header: declares,
    hostedSettings: declares,
    hoursToMilliseconds:
      "A wrong limit is tried where the add-on compares a length with it.",
    httpResponse: carries,
    inputRefusalOf:
      "It gives Clockify's own message about a value that was not sent.",
    isAdmin: "The signed offline tests try each access level.",
    isDay: instant,
    isWorkspaceAdmin:
      "It reads one role of one person, which has no end to lose and no 0.",
    job: declares,
    json: carries,
    jsonLogger: carries,
    link: declares,
    linkPage: declares,
    managedSettings: declares,
    number: declares,
    operatorVariables: outside,
    readBody: carries,
    readQuery: carries,
    recordOrGone: single,
    redefineAddon: outside,
    round:
      "A length that is always 0 is tried where the add-on works it out, before it is rounded.",
    stopTimer: "The faults of checkInvariants try a lost answer of a write.",
    tab: declares,
    text: declares,
    userDropdown: declares,
    userDropdownMultiple: declares,
    variableProblems: outside,
    view: declares,
    webhook: declares,
    workspaceCurrency:
      "It gives one name of a currency, which has no end to lose and no 0.",
    writeOnce: "The faults of checkInvariants try a lost answer of a write.",
  },
  [dates]: {
    entryListBounds:
      "Its bounds are wider than the period on purpose. The filter after it, entryStartsIn, is code of the add-on's choice.",
    entryStartsIn:
      "The bugs of the window that the add-on gives it are tried where the window is made.",
    isExactWeeklyRange: instant,
    parseWeeklyDateTime: instant,
    resolveInstant: instant,
    resolvePeriod: instant,
    resolveRelativeDay: instant,
  },
  [iter]: {
    IncompletePagesError: carries,
    RepeatedPageError: carries,
    mapPage: carries,
    readCompleteRecord: carries,
    readPage:
      "It reads one page. The add-on's own loop over pages is its code.",
  },
};

/** The argument (and its property) that holds the time zone. A call without one, or with "UTC", has no zone to ignore. */
export const zoneArgument = {
  dayWindow: [2],
  startOfDayIn: [1],
  dayIn: [1],
  localPeriod: [1, "timeZone"],
  clockHourIn: [2],
  parseTime: [1],
  localInstant: [1],
  workedDays: [1],
};

/** The bugs at the edge of a period. An add-on that leaves out the entries there itself cannot show them. */
export const edgeBugs = new Set(["start", "end", "utc"]);

export const unshownText = (noTest) =>
  `${noTest} shows what the add-on does with the entries that it reads here: write one in which they change an answer, a write or a stored row.`;

/** Other code that can use the entries of a read. What one user does with an entry says nothing about another one. */
export const otherUsersText = (noTest, others) =>
  `What the add-on reads here can also reach ${others
    .slice(0, 3)
    .map(({ place, code }) => `${place} \`${code}\``)
    .join(
      ", ",
    )}, and ${noTest.replace(/^N/, "n")} shows that this code leaves out such an entry.`;

/**
 * The code in the file of a reader of entries that no test runs. It can be the only code that uses what was read, as in
 * an add-on that looks for its own entry after a write whose answer was lost.
 */
export function unreachedText(noTest, unreached, source) {
  if (!unreached.length) return "";
  const code = unreached
    .slice(0, 3)
    .map(({ place, code }) => `${place} \`${code}\``);
  const lost = /\b(?:processRow|runWrite|writeOnce)\b/.test(source)
    ? ' For what follows a write whose answer is lost, call twin.clock.inject({ kind: "disconnect-after-write", caller: "addon", remaining: 1 }) before the add-on writes, and check that the record exists once.'
    : "";
  return ` ${noTest} runs ${code.join(", ")} in the same file. If that code uses the entries, test it.${lost}`;
}

const seeds = {
  start: ["start", "the period has an entry that starts there"],
  end: ["end", "the period has no entry that starts there"],
  running: ["inside", "the timer counts only if the request says so"],
  user: ["inside", "the time of the two people stays apart"],
};

/**
 * The lines of a test with the entry that is missing, and the answer to compare. `read` has the instants of a period that
 * the add-on read at `now`: its `start`, its `end` and one `inside`. `path` is the request that read it, with a token of
 * `timeZone`. Without one, a job or an event did.
 */
export function seedText(bug, { path, now, timeZone, ...read } = {}) {
  if (bug === "utc")
    return `In a test, give the workspace another zone with startTwin(t, { timeZone: "Pacific/Kiritimati" }), and save an entry within an hour of each end of the period that the add-on reads there.${read.start ? ` In this run the period was from ${read.start} to ${read.end}.` : ""}`;
  if (!read.start || !Object.hasOwn(seeds, bug)) return;
  const [at, right] = seeds[bug];
  const end = new Date(Date.parse(read[at]) + 3_600_000).toISOString();
  const entry = JSON.stringify({
    start: read[at],
    ...(bug !== "running" && { end: end.replace(".000Z", "Z") }),
    description: "Edge",
  });
  const save =
    bug === "user"
      ? `const [, other] = (await twin.user("GET", "/users")).body; await twin.user("POST", \`/user/\${other.id}/time-entries\`, ${entry});`
      : `await twin.user("POST", "/time-entries", ${entry});`;
  const twin = `const twin = await startTwin(t, ${JSON.stringify({ now, timeZone })});`;
  const act = path
    ? `const { body } = await twin.call(${JSON.stringify(path)}); Compare body with the right answer`
    : "Then run the job or send the event, and compare what the add-on stores or sends";
  return `In a test: ${twin} ${save} ${act}: ${right}.`;
}

/** For each bug: what it does, what to check, and what a test needs before the bug can show. */
export const helperBugTexts = {
  day: {
    bug: "reads the period one day early",
    check:
      "Compare the result for a fixed period with entries that you save on its first and last day and on the days just outside it.",
    needs: "a read of the period",
  },
  week: {
    bug: "reads the period one week early",
    check:
      "Compare the result for a fixed period with entries that you save in it and in the week before it.",
    needs: "a read of the period",
  },
  utc: {
    bug: "reads the period in UTC instead of the right time zone",
    check:
      "Run the check with a time zone far from UTC and a time close to local midnight.",
    needs: "a time close to local midnight in a time zone other than UTC",
  },
  page: {
    bug: "loses the end of the list",
    check:
      "Compare the result with every record that you made, not only with the first one.",
    needs: "a record in the list",
  },
  running: {
    bug: "counts a running timer as a finished hour",
    check:
      "Start a timer in the period and check what the add-on does with it.",
    needs: "a running timer in the period",
  },
  end: {
    bug: "takes an entry that starts exactly when the period ends",
    check:
      "Save an entry that starts at the instant the period ends and check that it does not count.",
    needs: "an entry that starts at the instant the period ends",
  },
  start: {
    bug: "loses an entry that starts exactly when the period starts",
    check:
      "Save an entry that starts at the first instant of the period and check that it counts.",
    needs: "an entry that starts at the first instant of the period",
  },
  user: {
    bug: "reads another user's entries",
    check:
      "Save entries for two users, with different lengths, and check whose entries the result holds. For a sum over all people, save entries for only one of the two.",
    needs:
      "a second user, whom the add-on can list, with entries in the period",
  },
  zero: {
    bug: "gives 0 for every entry",
    check:
      "Compare the number that the add-on shows or stores with one that the test works out from the entries.",
    needs: "an entry with a length and, for an amount, a rate",
  },
  deletes: {
    bug: "never learns that an entry was deleted",
    check:
      "Delete a record that the add-on knows and check its answer after the delete event.",
    needs: "a delete event",
  },
};
