/**
 * A workspace with more in it than the emulator's two people and two finished entries: what `npm run ready` and
 * the generated end-to-end test start the add-on with. Plain data, so this module needs no testkit.
 */
import { reportsNewRecord } from "../define/deliveries";
import { absences } from "./absences";

type Row = Record<string, unknown>;

/** The parts of the testkit's emulator that `fillWorkspace` reads and fills. */
export interface FillableWorkspace {
  readonly workspaceId: string;
  /** The person who installs the add-on. */
  readonly userId: string;
  /** The emulator's clock in epoch milliseconds. */
  now(): number;
  readonly state: object;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** One row more than the default page of a Clockify list, which holds 50. */
const LONG_LIST = 51;
/** The list of running timers has 10 rows on its default page, and one person runs one timer. */
const TIMERS = 11;

/** A stable ID that no emulator record has. `table` keeps the IDs of two tables apart. */
const id = (table: string, index: number) =>
  "5eed" + table.padEnd(4, "0") + index.toString(16).padStart(16, "0");
const rows = (count: number, row: (index: number) => Row) =>
  Array.from({ length: count }, (_, index) => row(index));
const iso = (at: number) => new Date(at).toISOString().replace(/\.\d+Z$/, "Z");
const rate = (amount: number) => ({ amount, currency: "USD" });
/** The price of a unit in the first category of expenses, in cents. */
const PER_UNIT = 50;
/**
 * Values for the fields that Clockify resets when an update leaves them out. A record without them has nothing to lose,
 * so a run with it could not show such an update.
 */
const LOSABLE: Readonly<Record<string, Row>> = {
  clients: {
    email: "office@example.invalid",
    address: "1 Main Street",
    note: "Pays after 30 days",
  },
  projects: {
    billable: true,
    note: "Ask the client first",
    timeEstimate: {
      estimate: "PT100H",
      type: "MANUAL",
      active: true,
      resetOption: "MONTHLY",
      includeNonBillable: true,
    },
  },
  expenseCategories: { hasUnitPrice: true, priceInCents: PER_UNIT, unit: "km" },
  invoices: { subject: "Work of the month", note: "Thank you" },
};

function table(state: object, name: string): Row[] {
  const found: unknown = Reflect.get(state, name);
  if (!Array.isArray(found)) throw new TypeError(`The emulator holds no table ${name}.`);
  return found as Row[];
}

/**
 * Give an add-on that calls `uses` something to do in the testkit's emulator. Each list operation in `uses` that
 * the emulator can page through gets more rows than its default page. One person has one team manager, one has two,
 * the owner has none, and one person left and still has an entry. One timer runs since 13 hours, the others are
 * younger; an add-on that reads attendance reports gets no timer. The entries lie in the days before the emulator's
 * clock. One entry of the owner has no description. The newest approval request covers a week with time for a client.
 */
export function fillWorkspace(clock: FillableWorkspace, uses: readonly string[]): void {
  const { state, workspaceId, userId: owner } = clock;
  const now = clock.now();
  const called = new Set(uses);
  const lists = (...operations: readonly string[]) => operations.some((name) => called.has(name));

  const user = (userId: string, name: string, fields: Row = {}): Row => ({
    id: userId,
    name,
    email: `${userId}@example.invalid`,
    activeWorkspace: workspaceId,
    defaultWorkspace: workspaceId,
    status: "ACTIVE",
    profilePicture: "",
    customFields: [],
    roles: [],
    settings: {
      weekStart: "MONDAY",
      timeZone: "UTC",
      timeFormat: "HOUR24",
      dateFormat: "YYYY-MM-DD",
    },
    memberships: [
      {
        userId,
        hourlyRate: null,
        costRate: null,
        targetId: workspaceId,
        membershipType: "WORKSPACE",
        membershipStatus: "ACTIVE",
      },
    ],
    ...fields,
  });
  const manages = (...people: readonly Row[]) => ({
    roles: [
      {
        role: "TEAM_MANAGER",
        entities: people.map((person) => ({ id: person.id, name: person.name })),
      },
    ],
  });
  const users = table(state, "users");
  const colleague = users.find((row) => row.id !== owner) ?? user(id("aa", 0), "Colleague");
  const shared = user(id("aa", 1), "Shared Report");
  const left = user(id("aa", 2), "Former Member");
  // Clockify keeps the account of a person who left; the membership of the workspace is what ends.
  left.memberships = [{ ...(left.memberships as Row[])[0], membershipStatus: "INACTIVE" }];
  const reports = uses.some((name) => name.startsWith("reports."));
  // The emulator answers no attendance report about a day with a running timer and other entries.
  const timers = lists("reports.attendance") ? 0 : lists("timeEntries.listInProgress") ? TIMERS : 2;
  const people = lists("users.list", "users.filterWorkspaceUsers", "balances.listForPolicy")
    ? LONG_LIST
    : timers;
  const members = rows(people, (i) => user(id("a", i), `Member ${i + 1}`));
  if (!users.includes(colleague)) users.push(colleague);
  users.push(
    user(id("aa", 3), "Team Lead", manages(colleague, shared)),
    user(id("aa", 4), "Deputy Lead", manages(shared)),
    shared,
    left,
    ...members,
  );

  const projects = table(state, "projects");
  const project = projects.find((row) => row.public === true) ?? projects.at(0) ?? { id: null };
  const entries = table(state, "entries");
  // The emulator computes report amounts only when every entry has rates.
  for (const row of entries) {
    row.hourlyRate ??= rate(0);
    row.costRate ??= rate(0);
  }
  const entry = (entryId: string, person: unknown, start: number, end: number | null): Row => ({
    id: entryId,
    userId: person,
    workspaceId,
    description: end === null ? "Running timer" : "Finished work",
    projectId: project.id,
    taskId: null,
    tagIds: [],
    billable: true,
    type: "REGULAR",
    isLocked: false,
    customFieldValues: [],
    kioskId: null,
    hourlyRate: rate(5_000),
    costRate: rate(0),
    timeInterval: {
      start: iso(start),
      end: end === null ? null : iso(end),
      duration: end === null ? null : "PT50M",
    },
  });
  const worked = reports || lists("timeEntries.listForUser") ? LONG_LIST : 2;
  // An entry inside one hour crosses no midnight, and no two entries start together: the emulator reports only such.
  const hour = Math.floor(now / HOUR);
  const hourOf = (entryId: string, person: unknown, ago: number) =>
    entry(entryId, person, (hour - ago) * HOUR + 5 * MINUTE, (hour - ago) * HOUR + 55 * MINUTE);
  entries.push(
    ...rows(worked, (i) => hourOf(id("e", i), owner, 3 * i + 3)),
    hourOf(id("e1", 0), colleague.id, 7),
    hourOf(id("e1", 1), left.id, 50),
    // The oldest timer first, so that a limit such as 12 hours is crossed by one of them.
    ...rows(timers, (i) =>
      entry(id("e2", i), members[i]!.id, now - (i === 0 ? 13 * HOUR : (i * HOUR) / 4), null),
    ),
  );

  const named = (kind: string, name: string, fields: Row = {}) =>
    rows(LONG_LIST, (i) => ({
      id: id(kind, i),
      name: `${name} ${i + 1}`,
      workspaceId,
      archived: false,
      ...fields,
    }));
  if (lists("clients.list")) table(state, "clients").push(...named("c1", "Client"));
  if (lists("tags.list")) table(state, "tags").push(...named("c2", "Tag"));
  if (lists("projects.list"))
    projects.push(
      ...named("c3", "Project", {
        public: true,
        billable: true,
        clientId: null,
        clientName: "",
        color: "#03A9F4",
        note: "",
        duration: "PT0S",
        hourlyRate: null,
        costRate: null,
        memberships: [],
      }),
    );
  if (lists("tasks.list") && projects[0])
    table(state, "tasks").push(
      ...rows(LONG_LIST, (i) => ({
        id: id("c4", i),
        name: `Task ${i + 1}`,
        projectId: projects[0]!.id,
        status: "ACTIVE",
        assigneeIds: [],
        assigneeId: null,
        userGroupIds: [],
        estimate: "PT0S",
        budgetEstimate: 0,
        billable: false,
        hourlyRate: null,
        costRate: null,
        duration: "PT0S",
      })),
    );
  if (lists("userGroups.list"))
    table(state, "groups").push(...named("c5", "Group", { userIds: [colleague.id] }));
  const submitted = new Set<Row>();
  if (lists("approvals.list")) {
    const monday = new Date(now);
    monday.setUTCHours(0, 0, 0, 0);
    monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
    const week = 7 * 24 * HOUR;
    const person = { userId: colleague.id, userName: colleague.name };
    table(state, "approvals").push(
      // Without a status the list holds only the pending requests, so both states get more than one page.
      ...rows(2 * LONG_LIST, (i) => ({
        id: id("c6", i),
        workspaceId,
        dateRange: {
          start: iso(monday.getTime() - (i + 1) * week),
          end: iso(monday.getTime() - i * week - 1_000),
        },
        owner: { ...person, timeZone: "UTC", startOfWeek: "MONDAY" },
        status: {
          state: i % 2 === 0 ? "PENDING" : "APPROVED",
          updatedBy: colleague.id,
          updatedByUserName: colleague.name,
          updatedAt: iso(now),
          note: "",
        },
        creator: { ...person, userEmail: colleague.email },
      })),
    );
    // An add-on that looks at the submitted time finds some for a client. The other entries start at five past.
    const ofClient = projects.find((row) => row.clientId);
    const noon = monday.getTime() - week + 2.5 * 24 * HOUR;
    if (ofClient)
      entries.push({
        ...entry(id("e1", 2), colleague.id, noon + 6 * MINUTE, noon + 56 * MINUTE),
        projectId: ofClient.id,
      });
    // The emulator lists a request only when its entries have a project, rates of 0 and no tag.
    for (const row of entries) {
      const { start } = row.timeInterval as { readonly start: string };
      if (row.userId !== colleague.id || Date.parse(start) >= monday.getTime()) continue;
      row.projectId ??= project.id;
      row.hourlyRate = rate(0);
      submitted.add(row);
    }
  }
  if (lists("invoices.list", "invoices.filter")) {
    const client = table(state, "clients").at(0);
    table(state, "invoices").push(
      ...rows(LONG_LIST, (i) => ({
        id: id("c7", i),
        userId: owner,
        number: `INV-${i + 1}`,
        status: "UNSENT",
        issuedDate: iso(now - i * 24 * HOUR),
        dueDate: iso(now + (30 - i) * 24 * HOUR),
        clientId: client?.id ?? null,
        clientName: client?.name ?? "",
        amount: 0,
        paid: null,
        balance: 0,
        currency: "USD",
      })),
    );
  }
  if (lists("expenses.list")) {
    const categories = table(state, "expenseCategories");
    // The first category gets a price for each unit below. This one takes an amount of money.
    const perUnit = categories.at(0);
    const meals = { ...perUnit, id: id("cb", 0), name: "Meals" };
    categories.splice(1, 0, meals);
    table(state, "expenses").push(
      ...rows(LONG_LIST, (i) => {
        const bare = i % 2 === 1;
        const counted = perUnit !== undefined && i % 3 === 0;
        const quantity = counted ? i + 1 : 1;
        return {
          id: id("ca", i),
          workspaceId,
          // One expense is of a person who left.
          userId: i === LONG_LIST - 1 ? left.id : i % 4 < 2 ? owner : colleague.id,
          date: new Date(now - i * 24 * HOUR).toISOString().slice(0, 10) + "T00:00:00Z",
          categoryId: counted ? perUnit.id : meals.id,
          projectId: bare ? null : project.id,
          taskId: null,
          notes: bare ? null : `Expense ${i + 1}`,
          quantity,
          // Some are above any limit that an add-on may have, with and without a receipt.
          total: counted ? quantity * PER_UNIT : (i % 5 === 1 ? 125_000 : 1_250) + i,
          billable: !bare,
          fileId: bare ? null : id("cc", i),
          locked: false,
        };
      }),
    );
  }
  // The emulator starts with one policy and one request. The others are like them.
  const policy = table(state, "policies").at(0);
  if (policy && lists("timeOffPolicies.list", "balances.getForUser"))
    table(state, "policies").push(
      ...rows(LONG_LIST, (i) => ({ ...policy, id: id("c8", i), name: `Policy ${i + 1}` })),
    );
  const request = table(state, "timeOffRequests").at(0);
  // The first Monday from 30 days ahead on. 1970-01-01 was a Thursday, so a Monday is day 4 of a week from there.
  const soon = Math.floor(now / (24 * HOUR)) + 30;
  const monday = soon + ((11 - (soon % 7)) % 7);
  if (request && lists("timeOff.list"))
    table(state, "timeOffRequests").push(
      ...rows(LONG_LIST, (i) => {
        // Clockify takes no request for a weekend, so there are five in each week.
        const at = (monday + Math.floor(i / 5) * 7 + (i % 5)) * 24 * HOUR;
        const day = new Date(at).toISOString().slice(0, 10);
        const period = { start: `${day}T00:00:00Z`, end: `${day}T23:59:59Z` };
        const timeOffPeriod = { ...(request.timeOffPeriod as Row), period };
        return { ...request, id: id("c9", i), timeOffPeriod };
      }),
      // An add-on that reads time off must not take each request for whole days.
      ...absences(owner, (Math.floor(now / (24 * HOUR)) + 2) * 24 * HOUR).map((absence) => ({
        ...request,
        ...absence,
        status: { ...(request.status as Row), ...absence.status },
      })),
    );
  // The other half keeps its empty fields, for an add-on that looks for what a record lacks.
  const half = (name: string) => table(state, name).filter((_, i) => i % 2 === 0);
  for (const [name, fields] of Object.entries(LOSABLE))
    for (const row of half(name)) Object.assign(row, structuredClone(fields));
  for (const row of projects)
    for (const member of row.memberships as Row[]) member.hourlyRate ??= rate(5_000);
  for (const row of half("tasks")) row.assigneeIds = [owner];
  const tags = table(state, "tags");
  for (const row of half("entries"))
    if (!submitted.has(row)) row.tagIds = tags.slice(0, 1).map((tag) => tag.id);
  // It comes last, so every other record stays as it is.
  entries.push({ ...hourOf(id("e1", 3), owner, 4), description: "" });
  if (lists("tags.list")) tags.at(-1)!.archived = true;
}

/** Which records of the emulator's state an event is about. The first match counts. */
const EVENT_RECORDS: readonly (readonly [RegExp, string])[] = [
  [/^TIME_OFF/, "timeOffRequests"],
  [/TIMER|TIME_ENTRY/, "entries"],
  [/APPROVAL/, "approvals"],
  [/PROJECT/, "projects"],
  [/CLIENT/, "clients"],
  [/TASK/, "tasks"],
  [/TAG/, "tags"],
  [/^EXPENSE/, "expenses"],
  [/INVOICE/, "invoices"],
  [/^ASSIGNMENT/, "assignments"],
  [/^USER_GROUP/, "groups"],
  [/^USER_/, "users"],
];

const isRunning = (row: Row) => {
  const interval = row.timeInterval as Row | undefined;
  return interval !== undefined && interval.end === null;
};

/** The fields of a record that its own deliveries repeat. The emulator's records and the payloads name them alike. */
const REPEATED = ["id", "userId", "name", "description", "projectId", "billable", "timeInterval"];

/** One example delivery of a webhook event, and what it is about. */
export interface ExampleDelivery {
  readonly about: "a record of the workspace" | "a record that is gone";
  readonly payload: object;
}

/**
 * The deliveries that a handler of `event` must survive, made from an example `payload`: one about a record that is
 * gone when the handler reads it again, and one about a record that the emulator's `state` holds, if it holds one.
 * An event that reports a new record comes only about one that is there. `currentRecord` fails it otherwise, so that
 * Clockify sends it again.
 */
export function exampleDeliveries(
  event: string,
  payload: object,
  state: object,
): readonly ExampleDelivery[] {
  const name = EVENT_RECORDS.find(([pattern]) => pattern.test(event))?.[1];
  const running = event === "NEW_TIMER_STARTED";
  const finished = {
    start: "2026-01-01T00:00:00Z",
    end: "2026-01-02T00:00:00Z",
    duration: "PT24H",
  };
  const gone: readonly ExampleDelivery[] = reportsNewRecord(event)
    ? []
    : [
        {
          about: "a record that is gone",
          // The ID of an example names no record, and its timer still runs.
          payload:
            name === "entries"
              ? { ...payload, currentlyRunning: false, timeInterval: finished }
              : payload,
        },
      ];
  const records = name === undefined ? undefined : (Reflect.get(state, name) as unknown);
  if (!Array.isArray(records)) return gone;
  const record = (records as Row[]).find((row) => name !== "entries" || isRunning(row) === running);
  if (!record) return gone;
  const repeated = Object.entries(record).filter(([key]) => REPEATED.includes(key));
  return [
    ...gone,
    {
      about: "a record of the workspace",
      payload: { ...payload, ...structuredClone(Object.fromEntries(repeated)) },
    },
  ];
}
