import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { OutsideAnswer } from "@apet97/clockify-addon-sdk/testing";
import { startTwin } from "./twin.js";

/*
 * Tests of what the README and the spec promise. They were written without a look at the add-on's code. Each expected
 * time and week is worked out by hand from the zone and the first day of the week of the person, and stands in UTC.
 * The people of a test are made in that test; besides them there is only the owner, who installed the add-on.
 */
type Row = Record<string, unknown>;
const OWNER = "000000000000000000000002";
const PROJECT_A = "000000000000000000000a01";
const PROJECT_B = "000000000000000000000a02";
const MINUTE = 60_000;
/** Iceland keeps UTC all year, so 9:00 there is 09:00Z. */
const ICELAND = "Atlantic/Reykjavik";
const WEEKDAYS = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY"];
/** Monday 5 to Sunday 11 October 2026 in Iceland, as Clockify writes the period of an approval request. */
const LAST_WEEK = ["2026-10-05T00:00:00Z", "2026-10-11T23:59:59Z"] as const;
/** Whole days off in Iceland. Clockify counts them from midnight to midnight on the person's clock. */
const day = (date: string, last = date) =>
  [`${date}T00:00:00Z`, `${last}T23:59:59Z`] as const;

interface Message {
  /** The minute, such as 10-12 09:00, on Slack's clock. */
  readonly at: string;
  readonly to: string;
  readonly text: string;
}

/**
 * An office with a Slack workspace beside it. Slack behaves as its public documentation says: it finds a person by the
 * email address, and takes a message for the ID of that person.
 */
async function office(t: TestContext, now: string) {
  const twin = await startTwin(t, { now });
  const { state, workspaceId } = twin.clock;
  const users = state.users as Row[];
  users.splice(1);
  const timeOffRequests = state.timeOffRequests as unknown as Row[];
  for (const list of [state.approvals, timeOffRequests, state.entries])
    (list as unknown[]).length = 0;
  const owner = users[0]!;
  let last = 0;
  const id = () => (++last).toString(16).padStart(24, "c0de00000000");
  const named = (userId: string) => users.find((user) => user.id === userId)!;

  const nameOf = (email: string) =>
    String(users.find((user) => user.email === email)?.name ?? email);
  const slackId = (email: string) =>
    "U" + Buffer.from(email).toString("hex").toUpperCase();
  const minute = () =>
    new Date(twin.now()).toISOString().slice(5, 16).replace("T", " ");
  /** Every message that reached Slack, also one that Slack then refused. */
  const tries: Message[] = [];
  /** What Slack answers instead of taking a message, or of finding a person. */
  const slack: {
    post?: (
      message: Message,
    ) => OutsideAnswer | undefined | Promise<OutsideAnswer | undefined>;
    find?: (name: string) => OutsideAnswer | undefined;
  } = {};
  twin.outside.answer = async ({ path, body }) => {
    const { pathname, searchParams } = new URL(path, "https://slack.invalid");
    if (pathname.endsWith("/users.lookupByEmail")) {
      const email = searchParams.get("email") ?? "";
      return (
        slack.find?.(nameOf(email)) ??
        Response.json({ ok: true, user: { id: slackId(email) } })
      );
    }
    if (!pathname.endsWith("/chat.postMessage"))
      return Response.json({ ok: true });
    const { channel, text } = JSON.parse(body) as {
      channel: string;
      text: string;
    };
    const email = Buffer.from(channel.slice(1), "hex").toString();
    const message = { at: minute(), to: nameOf(email), text };
    tries.push(message);
    return (await slack.post?.(message)) ?? Response.json({ ok: true });
  };

  /** A person of the workspace. The list of people says MONDAY for everybody; the profile has the real first day. */
  function person(
    name: string,
    zone = ICELAND,
    {
      weekStart = "MONDAY",
      workingDays = WEEKDAYS,
      roles = [],
      ...fields
    }: Row = {},
  ) {
    const userId = id();
    const membership = (owner.memberships as Row[])[0];
    users.push({
      ...owner,
      id: userId,
      name,
      email: `${userId}@example.com`,
      roles,
      settings: { ...(owner.settings as Row), timeZone: zone },
      memberships: [{ ...membership, userId }],
      ...fields,
    });
    state.memberProfiles.push({
      id: userId as never,
      weekStart: weekStart as string,
      workingDays: workingDays as string[],
      workCapacity: "PT8H",
    });
    return userId;
  }

  return {
    twin,
    tries,
    slack,
    person,
    users,
    timeOffRequests,
    teamManager: (...people: string[]) => ({
      roles: [{ role: "TEAM_MANAGER", entities: people.map((id) => ({ id })) }],
    }),
    projectManager: (...projects: string[]) => ({
      roles: [
        { role: "PROJECT_MANAGER", entities: projects.map((id) => ({ id })) },
      ],
    }),
    /** An approval request. `start` is the first instant of the period and `end` its last second. */
    timesheet(
      userId: string,
      status: string,
      [start, end]: readonly [string, string] = LAST_WEEK,
      type = "TIMESHEET",
    ) {
      const { name, email, settings } = named(userId);
      const { timeZone } = settings as { timeZone: string };
      const request = {
        id: id(),
        workspaceId,
        dateRange: { start, end },
        owner: { userId, userName: name, timeZone, startOfWeek: "MONDAY" },
        status: { state: status, updatedBy: userId, updatedAt: end, note: "" },
        type,
        creator: { userId, userName: name, userEmail: email },
      };
      state.approvals.push(request);
      return request.id;
    },
    /**
     * A time-off request, in days unless `hours` says how long it is. A half of an 8-hour day is 9:00 to 13:00 or 13:00
     * to 17:00 on the person's clock. Clockify writes these hours into the request (live-time-off-more.json, rows 56
     * and 58).
     */
    timeOff(
      userId: string,
      status: string,
      [start, end]: readonly [string, string],
      {
        half,
        hours,
      }: { half?: "FIRST_HALF" | "SECOND_HALF"; hours?: number } = {},
    ) {
      const clock = (hour: number) =>
        new Date(Date.parse(start) + hour * 60 * MINUTE)
          .toISOString()
          .replace(".000Z", "Z");
      const from = half === "SECOND_HALF" ? 13 : 9;
      const request = {
        id: id(),
        workspaceId,
        policyId: state.policies[0]!.id as string,
        policyName: "Vacation",
        timeUnit: hours ? "HOURS" : "DAYS",
        userId: userId as never,
        requesterUserId: userId,
        note: "",
        createdAt: "2026-01-05T08:00:00Z",
        balanceDiff: hours ?? (half ? 0.5 : 1),
        status: { statusType: status, note: null },
        timeOffPeriod: {
          period: { start, end },
          halfDay: half !== undefined,
          halfDayPeriod: half ?? "NOT_DEFINED",
          halfDayHours: half
            ? { start: clock(from), end: clock(from + 4) }
            : null,
        },
      };
      timeOffRequests.push(request);
      return request.id;
    },
    holiday(name: string, startDate: string, endDate: string, who: Row) {
      state.holidays.push({
        id: id(),
        workspaceId,
        name,
        userIds: [],
        userGroupIds: [],
        everyoneIncludingNew: false,
        occursAnnually: false,
        automaticTimeEntryCreation: false,
        projectId: null,
        taskId: null,
        datePeriod: { startDate, endDate },
        ...who,
      });
    },
    group(...userIds: string[]) {
      const group = { id: id(), name: "Group " + last, workspaceId, userIds };
      state.groups.push(group);
      return group.id;
    },
    /** One hour of finished work. */
    work(userId: string, projectId: string, start: string) {
      const end = new Date(Date.parse(start) + 60 * MINUTE).toISOString();
      const free = { amount: 0, currency: "USD" };
      const entry = {
        id: id(),
        userId: userId as never,
        workspaceId,
        description: "Work",
        projectId,
        taskId: null,
        tagIds: [],
        billable: false,
        type: "REGULAR",
        isLocked: false,
        customFieldValues: [],
        kioskId: null,
        hourlyRate: free,
        costRate: free,
        timeInterval: {
          start,
          end: end.replace(".000Z", "Z"),
          duration: "PT1H",
        },
      };
      (state.entries as unknown[]).push(entry);
    },
    approvalSettings(change: Row) {
      const approvalSettings = {
        approvalEnabled: true,
        approvalPeriod: "WEEKLY",
        approvalRoles: ["ADMIN", "TEAM_MANAGER"],
        ...change,
      };
      twin.clock.configure({ settings: { approvalSettings } });
    },
    async connect(token = "xoxb-first") {
      const { status } = await twin.call("/actions/connect", {
        method: "POST",
        user: OWNER,
        body: { token },
      });
      assert.equal(status, 200, "Slack takes the token.");
    },
    async switch(person: string, reminders: "on" | "off") {
      const { status } = await twin.call("/actions/switch", {
        method: "POST",
        user: OWNER,
        body: { person, reminders },
      });
      assert.equal(status, 200, "The switch is saved.");
    },
    /** The tab as the owner sees it: its text, and the reason of each person in its table. */
    async tab() {
      const page = await twin.call("/components/reminders", { user: OWNER });
      const html = String(page.body);
      const plain = (part: string) =>
        part
          .replace(/<[^>]+>/g, " ")
          .replace(/\s+/g, " ")
          .trim();
      const reasons: Record<string, string> = {};
      for (const [row] of html.matchAll(/<tr\b[\s\S]*?<\/tr>/g)) {
        const cells = [...row.matchAll(/<(t[hd])\b[\s\S]*?<\/\1>/g)];
        const [on = "", who = "", why = ""] = cells.map(([c]) => plain(c));
        // The first row has the names of the columns.
        if (/\d/.test(on)) reasons[`${on.split(" ")[0]} ${who}`] = why;
      }
      return { text: plain(html), reasons };
    },
    /** The cron trigger at each of these times. */
    async run(...times: string[]) {
      for (const time of times) {
        const at = Math.max(Date.parse(time), twin.now());
        for (const { status, error } of await twin.runSchedules({ at }))
          assert.equal(status, "succeeded", `The run at ${time}: ${error}`);
      }
    },
    /** The cron trigger every five minutes, from the first time to the last. */
    async runEach5Minutes(from: string, to: string) {
      for (let at = Date.parse(from); at <= Date.parse(to); at += 5 * MINUTE)
        await this.run(new Date(at).toISOString());
    },
    /** When Slack got a message for each person, by name. */
    times() {
      const times: Record<string, string[]> = {};
      for (const { to, at } of tries) (times[to] ??= []).push(at);
      return times;
    },
  };
}

/** How Slack says that it did not do what it was asked. */
const slackError = (error: string) => Response.json({ ok: false, error });
/** The days that a message names. */
const days = ({ text }: Message) => text.match(/\d{4}-\d\d-\d\d/g)?.join(" ");
const sorted = (names: Iterable<string>) => [...names].sort();

test("On Monday morning everybody who has not submitted the timesheet of last week gets one message, which names the week.", async (t) => {
  const o = await office(t, "2026-10-11T18:30:00Z");
  await o.connect();
  const belgrade = "Europe/Belgrade";
  // Midnight in Belgrade is 22:00Z in October.
  const week = ["2026-10-04T22:00:00Z", "2026-10-11T21:59:59Z"] as const;
  const before = ["2026-09-27T22:00:00Z", "2026-10-04T21:59:59Z"] as const;
  const now = ["2026-10-11T22:00:00Z", "2026-10-18T21:59:59Z"] as const;
  o.person("Kai", "Pacific/Kiritimati"); // UTC+14: Monday morning is on Sunday in UTC.
  o.person("Nima", "Asia/Kathmandu", { weekStart: "SUNDAY" }); // UTC+5:45
  o.person("Ana", belgrade);
  o.person("Tess", belgrade, { weekStart: "TUESDAY" });
  o.person("Ben", "America/New_York", { weekStart: "SUNDAY" }); // UTC-4
  o.person("Pia", "Pacific/Pago_Pago"); // UTC-11: 9:00 is 20:00Z.
  o.timesheet(o.person("Rejected", belgrade), "REJECTED", week);
  o.timesheet(o.person("Withdrawn", belgrade), "WITHDRAWN_APPROVAL", week);
  o.timesheet(o.person("Expenses", belgrade), "PENDING", week, "EXPENSE");
  o.timesheet(o.person("Week before", belgrade), "APPROVED", before);
  o.timesheet(o.person("This week", belgrade), "PENDING", now);
  // These five have submitted it, or are no active people.
  o.timesheet(o.person("Waiting", belgrade), "PENDING", week);
  o.timesheet(o.person("Approved", belgrade), "APPROVED", week);
  const again = o.person("Submitted again", belgrade);
  o.timesheet(again, "REJECTED", week);
  o.timesheet(again, "PENDING", week);
  o.timesheet(o.person("Moved since", "America/New_York"), "APPROVED", week);
  o.person("Left", belgrade);
  (o.users.at(-1)!.memberships as Row[])[0]!.membershipStatus = "INACTIVE";

  // Five minutes before 9:00 of each zone, at 9:00, and after it.
  for (const nine of [
    "2026-10-11T19:00:00Z",
    "2026-10-12T03:15:00Z",
    "2026-10-12T07:00:00Z",
    "2026-10-12T09:00:00Z",
    "2026-10-12T13:00:00Z",
    "2026-10-12T20:00:00Z",
  ]) {
    const at = (minutes: number) =>
      new Date(Date.parse(nine) + minutes * MINUTE).toISOString();
    await o.run(at(-5), at(0), at(5), at(10));
  }

  const got = Object.fromEntries(
    o.tries.map((message) => [message.to, `${message.at} ${days(message)}`]),
  );
  const monday = "2026-10-05 2026-10-11";
  const sunday = "2026-10-04 2026-10-10";
  assert.deepEqual(got, {
    Kai: `10-11 19:00 ${monday}`,
    Nima: `10-12 03:15 ${sunday}`,
    Ana: `10-12 07:00 ${monday}`,
    Rejected: `10-12 07:00 ${monday}`,
    Withdrawn: `10-12 07:00 ${monday}`,
    Expenses: `10-12 07:00 ${monday}`,
    "Week before": `10-12 07:00 ${monday}`,
    "This week": `10-12 07:00 ${monday}`,
    // The week from Tuesday 6 October still runs on this Monday.
    Tess: "10-12 07:00 2026-09-29 2026-10-05",
    // The owner's profile names no first day, and weeks of the workspace start on Sunday.
    "Mock User": `10-12 09:00 ${sunday}`,
    Ben: `10-12 13:00 ${sunday}`,
    Pia: `10-12 20:00 ${monday}`,
  });
  assert.equal(o.tries.length, 12, "Nobody gets two messages.");
});

test("Last week and the morning follow the person's own clock, also when it changes at midnight.", async (t) => {
  const sunday = { weekStart: "SUNDAY" };
  // Havana puts its clock back on Sunday 1 November at 1:00, so that midnight comes at 04:00Z and again at 05:00Z. On the
  // Azores the midnight that starts Sunday 25 October comes twice. New York changes on 1 November too.
  const autumn = await office(t, "2026-11-02T09:00:00Z");
  await autumn.connect();
  const zones = {
    Havana: [
      ["2026-10-18T04:00:00Z", "2026-10-25T03:59:59Z"],
      ["2026-10-25T04:00:00Z", "2026-11-01T03:59:59Z"],
      ["2026-11-01T04:00:00Z", "2026-11-08T04:59:59Z"],
    ],
    Azores: [
      ["2026-10-18T00:00:00Z", "2026-10-24T23:59:59Z"],
      ["2026-10-25T00:00:00Z", "2026-11-01T00:59:59Z"],
      ["2026-11-01T01:00:00Z", "2026-11-08T00:59:59Z"],
    ],
  } as const;
  for (const [city, weeks] of Object.entries(zones)) {
    const zone = city === "Havana" ? "America/Havana" : "Atlantic/Azores";
    for (const [i, name] of ["before", "last", "after"].entries())
      autumn.timesheet(
        autumn.person(`${city} ${name}`, zone, sunday),
        "APPROVED",
        weeks[i],
      );
  }
  const newYork = "America/New_York";
  autumn.person("New York", newYork);
  autumn.timesheet(autumn.person("New York last", newYork), "APPROVED", [
    "2026-10-26T04:00:00Z",
    "2026-11-02T04:59:59Z",
  ]);
  // 9:00 in New York was 13:00Z the week before. It is 14:00Z now.
  await autumn.run("2026-11-02T09:55:00Z", "2026-11-02T10:00:00Z");
  await autumn.run("2026-11-02T13:00:00Z", "2026-11-02T13:55:00Z");
  await autumn.run("2026-11-02T14:00:00Z", "2026-11-02T14:05:00Z");
  assert.deepEqual(autumn.times(), {
    "Mock User": ["11-02 09:55"],
    "Azores before": ["11-02 10:00"],
    "Azores after": ["11-02 10:00"],
    "Havana before": ["11-02 14:00"],
    "Havana after": ["11-02 14:00"],
    "New York": ["11-02 14:00"],
  });

  // Beirut skips the hour from midnight to 1:00 on Sunday 29 March, so that Sunday starts at 1:00, 22:00Z.
  const spring = await office(t, "2026-04-06T05:00:00Z");
  await spring.connect();
  for (const [name, start, end] of [
    ["before", "2026-03-21T22:00:00Z", "2026-03-28T21:59:59Z"],
    ["last", "2026-03-28T22:00:00Z", "2026-04-04T20:59:59Z"],
    ["after", "2026-04-04T21:00:00Z", "2026-04-11T20:59:59Z"],
  ] as const)
    spring.timesheet(spring.person(name, "Asia/Beirut", sunday), "APPROVED", [
      start,
      end,
    ]);
  await spring.run("2026-04-06T05:55:00Z", "2026-04-06T06:00:00Z");
  assert.deepEqual(spring.times(), {
    before: ["04-06 06:00"],
    after: ["04-06 06:00"],
  });
  assert.deepEqual(spring.tries.map(days), [
    "2026-03-29 2026-04-04",
    "2026-03-29 2026-04-04",
  ]);
});

test("Nobody gets a reminder on a day off or after a whole week off, and the tab says why; half a day and a pending request are no day off.", async (t) => {
  const o = await office(t, "2026-10-11T19:00:00Z");
  await o.connect();
  const MONDAY = day("2026-10-12");
  const hours = (from: string, to: string) =>
    [`2026-10-12T${from}:00Z`, `2026-10-12T${to}:00Z`] as const;
  const morning = hours("09:00", "13:00");
  // Off on Monday 12 October.
  o.holiday("Own holiday", "2026-10-12", "2026-10-12", {
    userIds: [o.person("Holiday")],
  });
  o.holiday("Group holiday", "2026-10-10", "2026-10-13", {
    userGroupIds: [o.group(o.person("Holiday of the group"))],
  });
  o.holiday("Yearly holiday", "2024-10-12", "2024-10-12", {
    userIds: [o.person("Holiday of each year")],
    occursAnnually: true,
  });
  o.person("Free Mondays", ICELAND, { workingDays: WEEKDAYS.slice(1) });
  o.timeOff(o.person("Day"), "APPROVED", MONDAY);
  const halves = o.person("Two halves");
  o.timeOff(halves, "APPROVED", MONDAY, { half: "FIRST_HALF" });
  o.timeOff(halves, "APPROVED", MONDAY, { half: "SECOND_HALF" });
  const eight = o.person("Eight hours");
  o.timeOff(eight, "APPROVED", hours("09:00", "17:00"), { hours: 8 });
  const both = o.person("First half and four hours after it");
  o.timeOff(both, "APPROVED", MONDAY, { half: "FIRST_HALF" });
  o.timeOff(both, "APPROVED", hours("13:00", "17:00"), { hours: 4 });
  // Midnight in Auckland is 11:00Z of the day before.
  const AUCKLAND = "Pacific/Auckland";
  o.timeOff(o.person("Monday in Auckland", AUCKLAND), "APPROVED", [
    "2026-10-11T11:00:00Z",
    "2026-10-12T10:59:59Z",
  ]);
  // Off on each working day from Monday 5 to Friday 9 October.
  o.timeOff(o.person("Week"), "APPROVED", day("2026-10-05", "2026-10-09"));
  const mixed = o.person("Days and holiday");
  o.timeOff(mixed, "APPROVED", day("2026-10-05", "2026-10-07"));
  o.holiday("Two days", "2026-10-08", "2026-10-09", { userIds: [mixed] });

  // At work on Monday, and for at least one day of the week before.
  o.holiday("Sunday", "2026-10-11", "2026-10-11", {
    userIds: [o.person("Holiday yesterday")],
  });
  o.timeOff(o.person("Half a day"), "APPROVED", MONDAY, { half: "FIRST_HALF" });
  o.timeOff(o.person("Four hours"), "APPROVED", morning, { hours: 4 });
  // Clockify keeps several approved requests for the same hours (live-more-time-forms.json, rows 295 to 299). They are
  // still one morning.
  const twice = o.person("Same four hours twice");
  o.timeOff(twice, "APPROVED", morning, { hours: 4 });
  o.timeOff(twice, "APPROVED", morning, { hours: 4 });
  const same = o.person("First half and the same four hours");
  o.timeOff(same, "APPROVED", MONDAY, { half: "FIRST_HALF" });
  o.timeOff(same, "APPROVED", morning, { hours: 4 });
  o.timeOff(o.person("Tuesday in Auckland", AUCKLAND), "APPROVED", [
    "2026-10-12T11:00:00Z",
    "2026-10-13T10:59:59Z",
  ]);
  o.timeOff(o.person("Pending day"), "PENDING", MONDAY);
  o.timeOff(o.person("Rejected day"), "REJECTED", MONDAY);
  const fourDays = day("2026-10-05", "2026-10-08");
  o.timeOff(o.person("Four days of five"), "APPROVED", fourDays);

  // Monday morning in Auckland, and then in Iceland.
  await o.runEach5Minutes("2026-10-11T19:55:00Z", "2026-10-11T20:05:00Z");
  await o.runEach5Minutes("2026-10-12T08:55:00Z", "2026-10-12T09:15:00Z");

  const { reasons } = await o.tab();
  assert.deepEqual(sorted(Object.keys(reasons)), [
    "Monday Day",
    "Monday Days and holiday",
    "Monday Eight hours",
    "Monday First half and four hours after it",
    "Monday Free Mondays",
    "Monday Holiday",
    "Monday Holiday of each year",
    "Monday Holiday of the group",
    "Monday Monday in Auckland",
    "Monday Two halves",
    "Monday Week",
  ]);
  assert.match(reasons["Monday Holiday of the group"]!, /Group holiday/);
  assert.ok(Object.values(reasons).every(Boolean), "Each has a reason.");
  assert.deepEqual(sorted(Object.keys(o.times())), [
    "First half and the same four hours",
    "Four days of five",
    "Four hours",
    "Half a day",
    "Holiday yesterday",
    "Mock User",
    "Pending day",
    "Rejected day",
    "Same four hours twice",
    "Tuesday in Auckland",
  ]);
});

test("On Wednesday each manager who may approve an open timesheet gets one message, which names nobody.", async (t) => {
  const wednesday = [
    "2026-10-14T08:55:00Z",
    "2026-10-14T09:00:00Z",
    "2026-10-14T09:05:00Z",
  ];
  const before = ["2026-09-28T00:00:00Z", "2026-10-04T23:59:59Z"] as const;
  /** Ana worked for project A in the week of her timesheet, and for project B on the day after it. */
  const people = async (approvalRoles: string[]) => {
    const o = await office(t, "2026-10-14T08:00:00Z");
    await o.connect();
    o.approvalSettings({ approvalRoles });
    const [ana, ben] = [o.person("Ana"), o.person("Ben")];
    const [cleo, eve] = [o.person("Cleo"), o.person("Eve")];
    o.person("Team of both", ICELAND, o.teamManager(ana, ben));
    o.person("Project A", ICELAND, o.projectManager(PROJECT_A));
    o.person("Project B", ICELAND, o.projectManager(PROJECT_B));
    o.person("Nothing left", ICELAND, o.teamManager(cleo));
    o.person("Only expenses", ICELAND, o.teamManager(eve));
    o.work(ana, PROJECT_A, "2026-10-11T22:30:00Z");
    o.work(ana, PROJECT_B, "2026-10-12T00:00:00Z");
    o.timesheet(ana, "PENDING");
    o.timesheet(ben, "PENDING");
    o.timesheet(ben, "PENDING", before);
    o.timesheet(cleo, "APPROVED");
    o.timesheet(eve, "PENDING", LAST_WEEK, "EXPENSE");
    await o.run(...wednesday);
    return o;
  };
  const both = await people(["ADMIN", "TEAM_MANAGER", "PROJECT_MANAGER"]);
  assert.deepEqual(both.times(), {
    "Team of both": ["10-14 09:00"],
    "Project A": ["10-14 09:00"],
  });
  // Slack gets an email address to find the person, and no name at all.
  const sent = both.twin.outside.calls.map(({ path, body }) => path + body);
  for (const { name } of both.users)
    assert.ok(
      sent.every((call) => !call.includes(String(name))),
      `Slack does not read ${String(name)}.`,
    );
  assert.deepEqual(both.tries.map(days), [undefined, undefined]);

  // Where project managers do not approve, nobody asks them to.
  const teams = await people(["ADMIN", "TEAM_MANAGER"]);
  assert.deepEqual(teams.times(), { "Team of both": ["10-14 09:00"] });

  // Where people submit a month, there is no timesheet of last week, and the one of September still waits.
  const months = await office(t, "2026-10-12T08:00:00Z");
  await months.connect();
  months.approvalSettings({ approvalPeriod: "MONTHLY" });
  // Clockify withdraws what waits when the period changes. The emulator does so at the next request about approvals.
  await months.run("2026-10-12T08:00:00Z");
  const ana = months.person("Ana");
  months.person("Manager", ICELAND, months.teamManager(ana));
  months.timesheet(ana, "PENDING", day("2026-09-01", "2026-09-30"));
  await months.run("2026-10-12T09:00:00Z", "2026-10-12T09:05:00Z");
  assert.deepEqual(months.times(), {});
  assert.match((await months.tab()).text, /nobody gets a reminder on Monday/);
  await months.run(...wednesday);
  assert.deepEqual(months.times(), { Manager: ["10-14 09:00"] });
});

test("When a person has no manager, or each manager is away on this Wednesday, the owner and the admins get the message.", async (t) => {
  const today = ["2026-10-14", "2026-10-14"] as const;
  type Office = Awaited<ReturnType<typeof office>>;
  const cases: Record<string, [(o: Office, ana: string) => unknown, string[]]> =
    {
      "no manager": [() => undefined, ["Admin", "Mock User"]],
      "an admin is away too": [
        (o) => o.timeOff(o.users[1]!.id as string, "APPROVED", day(today[0])),
        ["Mock User"],
      ],
      "the manager has a holiday": [
        (o, ana) =>
          o.holiday("Holiday", ...today, {
            userIds: [o.person("Manager", ICELAND, o.teamManager(ana))],
          }),
        ["Admin", "Mock User"],
      ],
      "the manager is switched off": [
        (o, ana) =>
          o.switch(o.person("Manager", ICELAND, o.teamManager(ana)), "off"),
        ["Admin", "Mock User"],
      ],
      "one of two managers is away": [
        (o, ana) => {
          const away = o.person("Away", ICELAND, o.teamManager(ana));
          o.timeOff(away, "APPROVED", day(today[0]));
          o.person("Present", ICELAND, o.teamManager(ana));
        },
        ["Present"],
      ],
      "everybody has a holiday": [
        (o) => o.holiday("Holiday", ...today, { everyoneIncludingNew: true }),
        [],
      ],
    };
  for (const [name, [arrange, expected]] of Object.entries(cases)) {
    const o = await office(t, "2026-10-14T08:00:00Z");
    await o.connect();
    o.person("Admin", ICELAND, { roles: [{ role: "WORKSPACE_ADMIN" }] });
    const ana = o.person("Ana");
    o.timesheet(ana, "PENDING");
    await arrange(o, ana);
    await o.run("2026-10-14T09:00:00Z", "2026-10-14T09:05:00Z");
    assert.deepEqual(sorted(o.tries.map(({ to }) => to)), expected, name);
    if (expected.includes("Mock User"))
      for (const { text } of o.tries) assert.match(text, /no manager/, name);
  }
});

test("A timesheet that is submitted or approved between two tries, and a manager who falls ill, count at once.", async (t) => {
  /** Slack is down at 9:00, so each message has to wait for its second try. */
  const down = ({ at }: Message) =>
    at.endsWith("09:00") ? slackError("service_unavailable") : undefined;
  const monday = await office(t, "2026-10-12T08:00:00Z");
  await monday.connect();
  monday.slack.post = down;
  const ana = monday.person("Ana");
  // Clockify refuses a week without time or expenses (live-approval-requests.json, row 44).
  monday.work(ana, PROJECT_A, "2026-10-06T10:00:00Z");
  monday.person("Ben");
  await monday.run("2026-10-12T09:00:00Z");
  await monday.twin.advance(MINUTE);
  await monday.twin.clock.act("approvals.submit", {
    userId: ana,
    start: "2026-10-06T10:00:00Z",
  });
  await monday.runEach5Minutes("2026-10-12T09:05:00Z", "2026-10-12T09:20:00Z");
  assert.deepEqual(monday.times(), {
    Ana: ["10-12 09:00"],
    Ben: ["10-12 09:00", "10-12 09:05"],
    "Mock User": ["10-12 09:00", "10-12 09:05"],
  });

  const wednesday = await office(t, "2026-10-14T08:00:00Z");
  await wednesday.connect();
  wednesday.slack.post = down;
  const [cleo, dan, eli] = ["Cleo", "Dan", "Eli"].map((name) =>
    wednesday.person(name),
  ) as [string, string, string];
  const request = wednesday.timesheet(cleo, "PENDING");
  wednesday.timesheet(dan, "PENDING");
  wednesday.timesheet(eli, "PENDING");
  const manager = (name: string, who: string) =>
    wednesday.person(name, ICELAND, wednesday.teamManager(who));
  manager("Nothing left", cleo);
  manager("Still open", dan);
  const ill = wednesday.timeOff(
    manager("Ill", eli),
    "PENDING",
    day("2026-10-14"),
  );
  await wednesday.run("2026-10-14T09:00:00Z");
  await wednesday.twin.advance(MINUTE);
  await wednesday.twin.clock.act("approvals.updateStatus", {
    approvalRequestId: request,
    state: "APPROVED",
  });
  await wednesday.twin.clock.act("timeOff.changeTimeOffRequestStatus", {
    requestId: ill,
    status: "APPROVED",
  });
  await wednesday.runEach5Minutes(
    "2026-10-14T09:05:00Z",
    "2026-10-14T09:20:00Z",
  );
  assert.deepEqual(wednesday.times(), {
    "Nothing left": ["10-14 09:00"],
    "Still open": ["10-14 09:00", "10-14 09:05"],
    Ill: ["10-14 09:00"],
    // Eli has no other manager, so the owner hears of the timesheet now.
    "Mock User": ["10-14 09:05"],
  });
});

test("An event about time off that comes twice, late or never leaves nobody with a wrong reminder, and nobody gets the same one twice.", async (t) => {
  const o = await office(t, "2026-10-12T08:00:00Z");
  await o.connect();
  o.slack.post = ({ at }) =>
    at.endsWith("09:00") ? slackError("ratelimited") : undefined;
  const MONDAY = day("2026-10-12");
  const request = (name: string, status: string) =>
    o.timeOff(o.person(name), status, MONDAY);
  const twice = request("Event twice", "PENDING");
  const lost = request("Event lost", "PENDING");
  const rejected = request("Rejected since", "PENDING");
  const moved = request("Moved to next week", "APPROVED");
  // Two cron calls at the same time are one run.
  await Promise.all(
    [1, 2].map(() => o.twin.runSchedules({ at: "2026-10-12T09:00:00Z" })),
  );
  await o.twin.advance(MINUTE);
  const { clock } = o.twin;
  const decide = async (requestId: string, status: string) => {
    await clock.act("timeOff.changeTimeOffRequestStatus", {
      requestId,
      status,
    });
    return clock.events.at(-1)!;
  };
  const again = async ({
    eventType,
    requestBody,
    id,
  }: (typeof clock.events)[number]) => {
    const { status } = await clock.sendWebhook(
      eventType,
      JSON.parse(requestBody),
      { idempotencyKey: id },
    );
    assert.ok(status < 300, `The add-on takes the event again: ${status}`);
  };
  const approval = await decide(twice, "APPROVED");
  await again(approval);
  await again({ ...approval, id: "another delivery" });
  // Clockify has this approval, and its event never comes.
  o.timeOffRequests.find((row) => row.id === lost)!.status = {
    statusType: "APPROVED",
  };
  // The event of an approval comes once more after the request was rejected.
  const old = await decide(rejected, "APPROVED");
  await decide(rejected, "REJECTED");
  await again({ ...old, id: "a late delivery" });
  const [start, end] = day("2026-10-19");
  await clock.act("timeOff.update", {
    requestId: moved,
    period: { start, end },
  });

  await o.runEach5Minutes("2026-10-12T09:05:00Z", "2026-10-12T09:20:00Z");
  assert.deepEqual(o.times(), {
    "Event twice": ["10-12 09:00"],
    "Event lost": ["10-12 09:00"],
    "Rejected since": ["10-12 09:00", "10-12 09:05"],
    "Moved to next week": ["10-12 09:05"],
    "Mock User": ["10-12 09:00", "10-12 09:05"],
  });
  const { reasons } = await o.tab();
  assert.deepEqual(sorted(Object.keys(reasons)), [
    "Monday Event lost",
    "Monday Event twice",
  ]);
});

test("When Slack does not take a message, it goes out again after 5, 10, 20, 40 and 80 minutes, the others get theirs, and a new token counts at once.", async (t) => {
  const o = await office(t, "2026-10-12T08:00:00Z");
  await o.connect();
  o.person("Ana");
  o.person("Refused");
  o.person("Not in Slack yet");
  let joined = false;
  o.slack.post = ({ to }) =>
    to === "Refused" ? slackError("a_code_that_nobody_knows") : undefined;
  o.slack.find = (name) =>
    name === "Not in Slack yet" && !joined
      ? slackError("users_not_found")
      : undefined;
  await o.runEach5Minutes("2026-10-12T09:00:00Z", "2026-10-12T10:50:00Z");
  const { reasons } = await o.tab();
  assert.match(reasons["Monday Refused"]!, /a_code_that_nobody_knows/);
  assert.match(reasons["Monday Not in Slack yet"]!, /account/);
  joined = true;
  await o.runEach5Minutes("2026-10-12T10:55:00Z", "2026-10-12T12:10:00Z");
  const five = ["09:00", "09:05", "09:15", "09:35", "10:15"];
  const { "Not in Slack yet": since, ...times } = o.times();
  assert.deepEqual(times, {
    "Mock User": ["10-12 09:00"],
    Ana: ["10-12 09:00"],
    // The next one after 11:35 would come after 160 minutes. The morning is over then.
    Refused: [...five, "11:35"].map((time) => "10-12 " + time),
  });
  assert.equal(since?.length, 1, "One message after the person joined Slack.");

  const token = await office(t, "2026-10-12T08:00:00Z");
  await token.connect();
  token.slack.post = () => slackError("token_revoked");
  await token.runEach5Minutes("2026-10-12T09:00:00Z", "2026-10-12T10:20:00Z");
  token.slack.post = undefined;
  await token.connect("xoxb-second");
  await token.runEach5Minutes("2026-10-12T10:25:00Z", "2026-10-12T10:35:00Z");
  assert.deepEqual(
    token.times()["Mock User"],
    [...five, "10:25"].map((time) => "10-12 " + time),
  );
  const { calls } = token.twin.outside;
  assert.equal(
    calls.at(-1)?.headers.get("authorization"),
    "Bearer xoxb-second",
  );
});

test("When nobody knows whether Slack has a message, it is not sent again, and the tab says so.", async (t) => {
  const o = await office(t, "2026-10-12T08:00:00Z");
  await o.connect();
  let answerNow = () => {};
  const late = new Promise<undefined>(
    (resolve) => (answerNow = () => resolve(undefined)),
  );
  const lost: Record<string, () => OutsideAnswer | Promise<undefined>> = {
    "Internal error": () => slackError("internal_error"),
    "Fatal error": () => slackError("fatal_error"),
    "No answer": () => "drop",
    "Broken answer": () => "broken-body",
    "Server error": () => 500,
    // Slack posts this message, and its answer comes after the add-on stopped waiting.
    "Late answer": () => late,
  };
  for (const name of Object.keys(lost)) o.person(name);
  o.slack.post = ({ to }) => lost[to]?.();
  // Nothing was posted when only the question who the person is got no answer.
  o.person("Search without answer");
  let searches = 0;
  o.slack.find = (name) =>
    name === "Search without answer" && ++searches === 1 ? "drop" : undefined;
  await o.runEach5Minutes("2026-10-12T09:00:00Z", "2026-10-12T10:00:00Z");
  answerNow();
  await o.connect("xoxb-second");
  await o.runEach5Minutes("2026-10-12T10:05:00Z", "2026-10-12T10:20:00Z");

  const count = Object.fromEntries(
    Object.entries(o.times()).map(([name, times]) => [name, times.length]),
  );
  assert.deepEqual(count, {
    ...Object.fromEntries(Object.keys(lost).map((name) => [name, 1])),
    "Search without answer": 1,
    "Mock User": 1,
  });
  const { reasons } = await o.tab();
  assert.deepEqual(
    sorted(Object.keys(reasons)),
    sorted(Object.keys(lost).map((name) => "Monday " + name)),
  );
  for (const why of Object.values(reasons)) assert.match(why, /^Perhaps/);
});

test("A reminder that could not go out by 12:00 is not sent later, and the tab says why.", async (t) => {
  // The trigger of the job stood still from 8:55 to 12:05.
  const still = await office(t, "2026-10-12T08:50:00Z");
  await still.connect();
  still.person("Ana");
  await still.run("2026-10-12T08:55:00Z", "2026-10-12T12:05:00Z");
  await still.run("2026-10-12T13:00:00Z", "2026-10-13T09:00:00Z");
  assert.deepEqual(still.times(), {});
  const missed = (await still.tab()).reasons;
  assert.deepEqual(sorted(Object.keys(missed)), [
    "Monday Ana",
    "Monday Mock User",
  ]);

  // Slack is connected at 11:52, and one run sends at most 60 messages: 5 of 65 people and the owner wait too long.
  const crowd = await office(t, "2026-10-12T11:30:00Z");
  for (let i = 1; i <= 65; i++) crowd.person("Person " + i);
  // The add-on reads the profiles of 20 people in each run.
  await crowd.runEach5Minutes("2026-10-12T11:35:00Z", "2026-10-12T11:50:00Z");
  await crowd.twin.advance(2 * MINUTE);
  await crowd.connect();
  await crowd.run("2026-10-12T11:55:00Z", "2026-10-12T12:00:00Z");
  await crowd.run("2026-10-12T12:05:00Z", "2026-10-12T15:00:00Z");
  assert.equal(crowd.tries.length, 60);
  assert.ok(crowd.tries.every(({ at }) => at === "10-12 11:55"));
  const { reasons } = await crowd.tab();
  const got = new Set(crowd.tries.map(({ to }) => to));
  const without = crowd.users
    .map(({ name }) => String(name))
    .filter((name) => !got.has(name));
  assert.deepEqual(
    sorted(Object.keys(reasons)),
    sorted(without.map((name) => "Monday " + name)),
  );
  // "Not sent to Slack." alone says what happened, and not why.
  for (const [name, why] of [
    ...Object.entries(missed),
    ...Object.entries(reasons),
  ])
    assert.notEqual(
      why.replace("Not sent to Slack.", "").trim(),
      "",
      `The tab does not say why ${name} got no reminder.`,
    );
});

test("In a company with 2,000 people in one time zone a morning is long enough: of 300 people each gets one message within 20 minutes, and one run sends at most 60.", async (t) => {
  const o = await office(t, "2026-10-12T07:40:00Z");
  await o.connect();
  const names = Array.from({ length: 299 }, (_, i) => "Person " + (i + 1));
  const ids = names.map((name) => o.person(name));
  // Each tenth person has submitted.
  const done = names.filter((_, i) => i % 10 === 0);
  for (const name of done)
    o.timesheet(ids[names.indexOf(name)]!, "PENDING", LAST_WEEK);
  // It is Monday morning further east, so the job reads the profiles, 20 in each run.
  await o.runEach5Minutes("2026-10-12T07:45:00Z", "2026-10-12T09:20:00Z");
  await o.run("2026-10-12T11:55:00Z", "2026-10-12T12:00:00Z");
  // 299 people and the owner, without the 30 who submitted.
  assert.equal(done.length, 30);
  assert.equal(o.tries.length, 270);
  assert.ok(o.tries.every(({ at }) => at <= "10-12 09:20"));
  const got = new Set(o.tries.map(({ to }) => to));
  assert.equal(got.size, 270, "Nobody gets two messages.");
  assert.ok(done.every((name) => !got.has(name)));
  const perRun = new Map<string, number>();
  for (const { at } of o.tries) perRun.set(at, (perRun.get(at) ?? 0) + 1);
  assert.ok(Math.max(...perRun.values()) <= 60, "One run sends 60 at most.");
});

test("An admin switches single people off and on, which counts for a reminder that waits, and nobody else opens the tab or changes it.", async (t) => {
  const o = await office(t, "2026-10-12T08:00:00Z");
  await o.connect();
  const ana = o.person("Ana");
  const ben = o.person("Ben");
  const manager = o.person("Manager", ICELAND, o.teamManager(ana, ben));
  for (const user of [ana, manager])
    for (const [path, body] of [
      ["/components/reminders"],
      ["/actions/switch", { person: user, reminders: "off" }],
      ["/actions/connect", { token: "xoxb-mine" }],
    ] as const) {
      const options = body ? { method: "POST" as const, user, body } : { user };
      assert.equal((await o.twin.call(path, options)).status, 403, path);
    }
  o.slack.post = ({ at }) =>
    at.endsWith("09:00") ? slackError("service_unavailable") : undefined;
  await o.run("2026-10-12T09:00:00Z");
  await o.switch(ana, "off");
  await o.switch(ben, "off");
  await o.run("2026-10-12T09:05:00Z", "2026-10-12T09:10:00Z");
  assert.deepEqual(sorted(Object.keys((await o.tab()).reasons)), [
    "Monday Ana",
    "Monday Ben",
  ]);
  await o.switch(ben, "on");
  await o.runEach5Minutes("2026-10-12T09:15:00Z", "2026-10-12T09:30:00Z");
  const { Ana, Ben, Manager } = o.times();
  assert.deepEqual(Ana, ["10-12 09:00"]);
  assert.deepEqual(Ben, ["10-12 09:00", "10-12 09:15"]);
  assert.deepEqual(Manager, ["10-12 09:00", "10-12 09:05"]);
});
