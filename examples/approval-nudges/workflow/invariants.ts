import {
  defineInvariants,
  type InvariantWorld,
} from "@apet97/clockify-addon-sdk/testing";

/**
 * What the add-on promises, checked against Clockify's own records and a Slack that keeps every message.
 * The rules work out each day off, each week and each approver themselves. They never ask the add-on.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEKDAYS = [
  "SUNDAY",
  "MONDAY",
  "TUESDAY",
  "WEDNESDAY",
  "THURSDAY",
  "FRIDAY",
  "SATURDAY",
];
/** Everybody works from 9:00 to 17:00. */
const WORK = 8 * 60;
/** Every time zone is a number of quarters of an hour away from UTC. */
const QUARTER = 15;
const ANA = "0000000000000000000000c1";
const IVAN = "0000000000000000000000c2";
const LEA = "0000000000000000000000c3";
const NIA = "0000000000000000000000c4";
const OMAR = "0000000000000000000000c5";
/** She is deactivated, and she still has the role of a manager. */
const PIA = "0000000000000000000000c6";
/** A person of the emulated workspace, whose timesheet waits from the start. */
const OTHER = "0000000000000000000000b2";

interface User {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly status: string;
  readonly memberships?: readonly { readonly membershipStatus: string }[];
  readonly settings: { readonly timeZone: string };
  readonly roles?: readonly {
    readonly role: string;
    readonly entities?: readonly { readonly id: string }[];
  }[];
}
interface Profile {
  readonly id: string;
  readonly weekStart?: string;
  readonly workingDays?: readonly string[];
}
interface TimeOff {
  readonly id: string;
  readonly userId: string;
  readonly status: { readonly statusType: string };
  readonly timeUnit: string;
  readonly timeOffPeriod: {
    readonly period: { readonly start: string; readonly end: string };
    readonly halfDay?: boolean;
    readonly halfDayHours?: { readonly start: string; readonly end: string };
  };
}
interface Holiday {
  readonly id: string;
  readonly datePeriod: { readonly startDate: string; readonly endDate: string };
  readonly everyoneIncludingNew: boolean;
  readonly userIds: readonly string[];
}
interface Approval {
  readonly id: string;
  readonly dateRange: { readonly start: string; readonly end: string };
  readonly owner: { readonly userId: string };
  readonly status: { readonly state: string };
  readonly type?: string;
}
interface Records {
  readonly users: User[];
  readonly memberProfiles: Profile[];
  readonly timeOffRequests: TimeOff[];
  readonly holidays: Holiday[];
  readonly approvals: Approval[];
  readonly entries: unknown[];
}
const records = (world: InvariantWorld) =>
  world.clock.state as unknown as Records;

/** One message that Slack got: for whom, on which day of this person, and whether Slack may have kept it. */
interface Post {
  readonly userId: string;
  readonly day: string;
  readonly kept: boolean;
}
/** What only Slack does. An outage, a 429, a refusal by status and a lost answer come from `checkInvariants`. */
type Trouble = "broken-body" | "internal_error" | "service_unavailable";
type Rule = "once" | "morning" | "day off" | "receiver";

/** What happened in one run. */
interface Run {
  readonly posts: Post[];
  /** What was wrong with a message at the moment when Slack got it. */
  readonly wrong: { readonly rule: Rule; readonly message: string }[];
  /** How often the job ran in the morning of somebody with a day off, and of somebody with nothing to do. */
  off: number;
  idle: number;
  readonly switchedOff: Set<string>;
  readonly troubles: Trouble[];
  /** The token that Slack takes, and the one that the admin saved last. */
  valid: string;
  saved: string | undefined;
  /** Slack refused the saved token. */
  refused: boolean;
  /** The Monday of the week in which nothing changes, at the end of a run. */
  quiet: string | undefined;
  /** 9:00 of the one morning of that week in which the job stands still. */
  still: number | undefined;
}
const runs = new WeakMap<object, Run>();
function run(world: InvariantWorld): Run {
  let state = runs.get(world.clock);
  if (!state)
    runs.set(
      world.clock,
      (state = {
        posts: [],
        wrong: [],
        off: 0,
        idle: 0,
        switchedOff: new Set(),
        troubles: [],
        valid: "slack-token-1",
        saved: undefined,
        refused: false,
        quiet: undefined,
        still: undefined,
      }),
    );
  return state;
}

const plus = (day: string, days: number) =>
  new Date(Date.parse(day) + days * DAY).toISOString().slice(0, 10);
const weekday = (day: string) => WEEKDAYS[new Date(day).getUTCDay()]!;
const mondayOf = (day: string) =>
  plus(day, -((new Date(day).getUTCDay() + 6) % 7));

/** What a clock in a time zone shows, such as "2026-12-21 09:05:00". */
const wall = (at: number, timeZone: string) =>
  new Date(at).toLocaleString("sv-SE", { timeZone });

/** The instant when a clock in a time zone shows a day and a time. */
function instant(day: string, time: string, timeZone: string) {
  const shown = Date.parse(`${day}T${time}Z`);
  const offset = (at: number) =>
    Date.parse(`${wall(at, timeZone).replace(" ", "T")}Z`) - at;
  return shown - offset(shown - offset(shown));
}
const iso = (at: number) => new Date(at).toISOString().replace(".000Z", "Z");

const active = (world: InvariantWorld) =>
  records(world).users.filter(
    ({ status, memberships }) =>
      (memberships?.[0]?.membershipStatus ?? status) === "ACTIVE",
  );
/** The people whose zone and profile the add-on can read. */
const readable = (world: InvariantWorld) =>
  active(world).filter(({ id }) => id !== NIA && id !== OMAR);
/** The people of this file and of the twin. The harness adds others, whom the steps leave alone. */
const ours = (users: readonly User[], world: InvariantWorld) =>
  users.filter(({ id }) => !world.everyday(id));
/** How the tab names the people. Two with one name have their email addresses beside it. */
function labels(world: InvariantWorld) {
  const users = active(world);
  return new Map(
    users.map(({ id, name, email }) => [
      id,
      users.some((user) => user.id !== id && user.name === name)
        ? `${name} (${email})`
        : name,
    ]),
  );
}
const isAdmin = ({ roles = [] }: User) =>
  roles.some(({ role }) => /^WORKSPACE_(OWN|ADMIN)$/.test(role));
/** A team manager whose role names nobody manages everybody. */
const manages = ({ roles = [] }: User, userId: string) =>
  roles.some(
    ({ role, entities }) =>
      role === "TEAM_MANAGER" &&
      (!entities || entities.some(({ id }) => id === userId)),
  );

const profileOf = (world: InvariantWorld, userId: string) => {
  const own = records(world).memberProfiles.find(({ id }) => id === userId);
  return {
    weekStart:
      own?.weekStart ??
      (world.clock.settings as { weekStart: string }).weekStart,
    workingDays: own?.workingDays ?? WEEKDAYS.slice(1, 6),
  };
};

/** The first day of a person's last full week, seen from one day. */
function lastWeek(world: InvariantWorld, userId: string, day: string) {
  const { weekStart } = profileOf(world, userId);
  let first = day;
  while (weekday(first) !== weekStart) first = plus(first, -1);
  return plus(first, -7);
}

/** Whether a clock shows a moment at which a reminder can come. */
const inMorning = (day: string, time: string) =>
  ["MONDAY", "WEDNESDAY"].includes(weekday(day)) &&
  "09:00:00" <= time &&
  time < "12:00:00";

/** Why a day is no day for a reminder, or undefined for a normal working day. */
function freeDay(world: InvariantWorld, { id, settings }: User, day: string) {
  const noon = instant(day, "12:00:00", settings.timeZone);
  const off = new Set<number>();
  for (const request of records(world).timeOffRequests) {
    const { period, halfDay, halfDayHours } = request.timeOffPeriod;
    if (request.userId !== id || request.status.statusType !== "APPROVED")
      continue;
    const { start, end } = halfDay ? halfDayHours! : period;
    if (!halfDay && request.timeUnit === "DAYS") {
      // Clockify keeps only the two instants. After a move to another time zone they are no midnights, and the first or
      // the last day is one of which the booking takes only an evening or an early morning.
      if (Date.parse(start) <= noon && noon <= Date.parse(end))
        return "time off";
      continue;
    }
    // Over several days these are the same hours on each of them.
    const [first, last] = [start, end].map((at) =>
      wall(Date.parse(at), settings.timeZone).split(" "),
    ) as [[string, string], [string, string]];
    if (day < first[0] || last[0] < day) continue;
    const [from, until] = [first, last].map(([, time]) => {
      const [hours, minutes] = time.split(":").map(Number) as [number, number];
      return hours * 60 + minutes;
    }) as [number, number];
    for (let at = from; at < until; at += QUARTER) off.add(at);
  }
  if (off.size * QUARTER >= WORK) return "time off";
  const holiday = records(world).holidays.some(
    ({ datePeriod, everyoneIncludingNew, userIds }) =>
      (everyoneIncludingNew || userIds.includes(id)) &&
      datePeriod.startDate <= day &&
      day <= datePeriod.endDate,
  );
  if (holiday) return "holiday";
  if (!profileOf(world, id).workingDays.includes(weekday(day)))
    return "without work";
}

/** Why a person gets no reminder on a Monday or a Wednesday, whatever waits for them. */
function reason(world: InvariantWorld, user: User, day: string) {
  if (run(world).switchedOff.has(user.id)) return "switched off";
  if (user.id === NIA) return "time zone";
  if (user.id === OMAR) return "profile";
  const today = freeDay(world, user, day);
  if (today || weekday(day) !== "MONDAY") return today;
  const first = lastWeek(world, user.id, day);
  if ([0, 1, 2, 3, 4, 5, 6].every((n) => freeDay(world, user, plus(first, n))))
    return "whole week";
}

/** Whether a person's timesheet of the last full week is open or approved. */
function submitted(world: InvariantWorld, { id, settings }: User, day: string) {
  const first = lastWeek(world, id, day);
  return records(world).approvals.some(({ owner, status, type, dateRange }) => {
    if (owner.userId !== id || type === "EXPENSE") return false;
    const middle =
      (Date.parse(dateRange.start) + Date.parse(dateRange.end)) / 2;
    const on = wall(middle, settings.timeZone).slice(0, 10);
    return (
      ["PENDING", "APPROVED"].includes(status.state) &&
      first <= on &&
      on < plus(first, 7)
    );
  });
}

/** The people for whom a timesheet waits on a Wednesday. */
function approvers(world: InvariantWorld, day: string) {
  const here = active(world).filter(
    (user) => user.roles?.length && !reason(world, user, day),
  );
  return new Set(
    records(world).approvals.flatMap(({ owner, status, type }) => {
      if (status.state !== "PENDING" || type === "EXPENSE") return [];
      const managers = here.filter((user) => manages(user, owner.userId));
      return managers.length ? managers : here.filter(isAdmin);
    }),
  );
}

/** Whether a person has something to do on a Monday or a Wednesday. */
const busy = (world: InvariantWorld, user: User, day: string) =>
  weekday(day) === "MONDAY"
    ? !submitted(world, user, day)
    : approvers(world, day).has(user);

/** Slack: an account for each email address, and a check of every message at the moment when it comes in. */
function slack(world: InvariantWorld) {
  const state = run(world);
  world.outside.answer = ({ path, headers, body }) => {
    const { pathname, searchParams } = new URL(path, "https://slack.com");
    if (headers.get("authorization") !== `Bearer ${state.valid}`) {
      state.refused = headers.get("authorization") === `Bearer ${state.saved}`;
      return Response.json({ ok: false, error: "invalid_auth" });
    }
    if (pathname === "/api/auth.test")
      return Response.json({ ok: true, team: "Example" });
    if (pathname === "/api/users.lookupByEmail") {
      const user = active(world).find(
        ({ email }) => email === searchParams.get("email"),
      );
      return Response.json(
        user
          ? { ok: true, user: { id: `U${user.id}` } }
          : { ok: false, error: "users_not_found" },
      );
    }
    const { channel } = JSON.parse(body) as { channel: string };
    const user = active(world).find(({ id }) => channel === `U${id}`);
    const wrong = (rule: Rule, message: string) =>
      void state.wrong.push({ rule, message });
    if (!user) wrong("receiver", `Slack got a message for ${channel}.`);
    else {
      const [day = "", time = ""] = wall(
        world.now(),
        user.settings.timeZone,
      ).split(" ");
      const trouble = state.troubles.shift();
      const seen = `${user.name} on ${weekday(day)} ${day} at ${time}`;
      if (
        state.posts.some((p) => p.kept && p.userId === user.id && p.day === day)
      )
        wrong("once", `A second message for ${seen}.`);
      state.posts.push({
        userId: user.id,
        day,
        kept: trouble !== "service_unavailable",
      });
      if (!inMorning(day, time)) wrong("morning", `A message for ${seen}.`);
      const off = reason(world, user, day);
      if (off) wrong("day off", `A message for ${seen}: ${off}.`);
      if (!busy(world, user, day))
        wrong(
          "receiver",
          `${seen}: ${weekday(day) === "MONDAY" ? "the timesheet is submitted" : "no timesheet waits for this person"}.`,
        );
      if (trouble === "broken-body") return trouble;
      if (trouble) return Response.json({ ok: false, error: trouble });
    }
    return Response.json({ ok: true, ts: "1.1" });
  };
}

/** The cells of the tab's table and the text of the whole tab, as an admin sees them. */
async function tab(world: InvariantWorld) {
  // Clockify answers now, so the tab has no reason to be old.
  world.clock.clearFaults?.(() => true);
  const response = await world.clock.sendComponent("/components/reminders");
  const markup = await response.text();
  if (!response.ok) throw new Error(`The tab answered ${response.status}.`);
  const plain = (html: string) =>
    html
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  return {
    text: plain(markup),
    rows: [...markup.matchAll(/<tr[^>]*>(.*?)<\/tr>/gs)]
      .map(([, row = ""]) =>
        [...row.matchAll(/<t[hd][^>]*>(.*?)<\/t[hd]>/gs)].map(([, cell = ""]) =>
          plain(cell),
        ),
      )
      .slice(1),
  };
}

async function connect(world: InvariantWorld) {
  const state = run(world);
  const response = await world.action("/actions/connect", {
    token: state.valid,
  });
  if (!response.ok) throw new Error(`connect answered ${response.status}.`);
  state.saved = state.valid;
  state.refused = false;
}

/** The people who can get a reminder now, with the day that it is for them. */
const inTheirMorning = (world: InvariantWorld) =>
  readable(world).flatMap((user) => {
    const [day = "", time = ""] = wall(
      world.now(),
      user.settings.timeZone,
    ).split(" ");
    return inMorning(day, time) ? [{ user, day }] : [];
  });

/** Switch the reminders of one person off or on, as an admin does in the tab. */
async function turn(
  world: InvariantWorld,
  user: User,
  reminders: "off" | "on",
) {
  const { switchedOff } = run(world);
  const { ok, status } = await world.action("/actions/switch", {
    person: user.id,
    reminders,
  });
  world.note(`${user.name} ${reminders}: ${status}`);
  // Clockify did not answer, so the admin sees an error and nothing changed.
  if (status === 503) return;
  if (!ok) throw new Error(`switch answered ${status}.`);
  if (reminders === "off") switchedOff.add(user.id);
  else switchedOff.delete(user.id);
}

/** Wait until an instant, if it lies ahead, and let the schedule run once. */
async function runAt(world: InvariantWorld, at: number) {
  if (at > world.now()) await world.advance(at - world.now());
  const state = run(world);
  for (const { user, day } of inTheirMorning(world))
    if (reason(world, user, day)) state.off++;
    else if (!busy(world, user, day)) state.idle++;
  for (const outcome of await world.app.runSchedules())
    if (outcome.status === "started") await outcome.completion;
}

/** Send a request as an admin does in Clockify's own pages. */
async function asAdmin(
  world: InvariantWorld,
  method: string,
  path: string,
  body?: unknown,
) {
  const response = await world.userFetch()(
    new Request(`${world.clock.url}/workspaces/${world.workspaceId}${path}`, {
      method,
      headers: { "x-api-key": "local", "content-type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    }),
  );
  if (!response.ok)
    throw new Error(
      `${method} ${path} returned ${response.status}: ${await response.text()}`,
    );
}

/** A change that people make in Clockify's pages. It sends the events that Clockify sends. */
const act = (world: InvariantWorld, change: string, input: object) =>
  (
    world.clock as unknown as {
      act(change: string, input: object): Promise<unknown>;
    }
  ).act(change, input);

/** The next Monday or Wednesday whose morning is not over in a time zone. */
function nextMorning(
  world: InvariantWorld,
  timeZone: string,
  days = ["MONDAY", "WEDNESDAY"],
) {
  let day = wall(world.now(), timeZone).slice(0, 10);
  while (
    !days.includes(weekday(day)) ||
    instant(day, "11:00:00", timeZone) <= world.now()
  )
    day = plus(day, 1);
  return day;
}

/** Somebody whose time off and timesheets matter: mostly one of the three with a team or a week of their own. */
const somebody = (world: InvariantWorld) =>
  world.random.pick(
    ours(readable(world), world).filter(
      ({ id }) => world.random.chance(0.2) || [ANA, IVAN, LEA].includes(id),
    ),
  )!;

/** Days that matter to somebody soon: the next morning, the one after it, or the whole week before. */
function someDays(world: InvariantWorld, user: User): [string, string] {
  const day = nextMorning(world, user.settings.timeZone);
  const first = lastWeek(world, user.id, day);
  return world.random.pick<[string, string]>([
    [day, day],
    [day, day],
    [plus(day, -1), plus(day, 2)],
    [first, plus(first, 6)],
  ])!;
}

/** The hours of a request for time off on each of its days. A request for whole days has none. */
type Hours = "09-11" | "09-13" | "13-17" | undefined;

/** The first and the last instant of some days, or of some hours on them. */
function periodOf(
  hours: Hours,
  [from, through]: readonly [string, string],
  timeZone: string,
) {
  const [start = "00:00:00", end = "23:59:59"] =
    hours?.split("-").map((hour) => `${hour}:00:00`) ?? [];
  return {
    start: iso(instant(from, start, timeZone)),
    end: iso(instant(through, end, timeZone)),
  };
}

/** Keep a request for time off as Clockify keeps it, because the twin books only one day in UTC. */
function book(
  world: InvariantWorld,
  { id: userId, name: userName, settings: { timeZone } }: User,
  hours: Hours,
  days: readonly [string, string],
  statusType: string,
) {
  const { timeOffRequests } = records(world);
  // A half of the day has its hours beside the period of the whole day.
  const half = /13/.test(hours ?? "") && world.random.chance(0.5);
  const id = `${timeOffRequests.length}`.padStart(24, "d");
  timeOffRequests.push({
    id,
    workspaceId: world.workspaceId,
    policyId: "000000000000000000000f01",
    policyName: "Mock Vacation",
    timeUnit: hours && !half ? "HOURS" : "DAYS",
    userId,
    userName,
    requesterUserId: userId,
    requesterUserName: userName,
    userTimeZone: timeZone,
    createdAt: iso(world.now()),
    balance: 0,
    balanceDiff: 1,
    note: "",
    status: { statusType },
    timeOffPeriod: {
      period: periodOf(half ? undefined : hours, days, timeZone),
      halfDay: half,
      halfDayPeriod: !half
        ? "NOT_DEFINED"
        : hours === "09-13"
          ? "FIRST_HALF"
          : "SECOND_HALF",
      halfDayHours: half ? periodOf(hours, days, timeZone) : null,
    },
  } as TimeOff);
  world.note(
    `${userName} books ${half ? "half " : ""}${hours ?? "days"} ${days.join(" to ")}: ${statusType}`,
  );
  return id;
}

/** Add a holiday as an admin does, for one person or for everybody. */
async function addHoliday(
  world: InvariantWorld,
  [startDate, endDate]: readonly [string, string],
  user?: User,
) {
  await asAdmin(world, "POST", "/holidays", {
    // Clockify refuses a second holiday with the same name, and no two requests come at the same time.
    name: `Holiday ${world.now()}`,
    datePeriod: { startDate, endDate },
    everyoneIncludingNew: !user,
    ...(user && {
      users: { ids: [user.id], contains: "CONTAINS", status: "ACTIVE" },
    }),
  });
  world.note(
    `holiday ${startDate} to ${endDate} for ${user?.name ?? "everybody"}`,
  );
}

/** Keep the timesheet of a person's last week before a day, because the twin submits only weeks from Monday in UTC. */
function submit(
  world: InvariantWorld,
  { id: userId, name: userName, settings: { timeZone } }: User,
  day: string,
  type: string,
  state: string,
) {
  const { approvals } = records(world);
  const first = lastWeek(world, userId, day);
  approvals.push({
    id: `${approvals.length}`.padStart(24, "e"),
    workspaceId: world.workspaceId,
    dateRange: {
      start: iso(instant(first, "00:00:00", timeZone)),
      end: iso(instant(plus(first, 6), "23:59:59", timeZone)),
    },
    owner: { userId, userName, timeZone, startOfWeek: weekday(first) },
    status: { state, updatedBy: userId, note: "" },
    type,
  } as Approval);
  world.note(`${userName} submits ${type} of ${first}: ${state}`);
}

/** The first message that broke a rule. Slack checks each message at the moment when it comes in. */
const wrongMessage =
  (rule: Rule, count: (state: Run) => number, record: string) =>
  (world: InvariantWorld) => {
    const state = run(world);
    world.compared(count(state), record);
    return state.wrong.find((found) => found.rule === rule)?.message;
  };

/** The first row of the tab that is wrong or missing. */
async function wrongRow(world: InvariantWorld): Promise<string | undefined> {
  const { rows } = await tab(world);
  const names = labels(world);
  const known = new Set(names.values());
  const stranger = rows.find(([, name = ""]) => !known.has(name));
  if (stranger) return `The tab names ${stranger[1]}.`;
  const { posts } = run(world);
  // Every channel that the add-on wrote to, also when Slack was down and gave no useful answer.
  const tried = new Set(
    world.outside.calls
      .filter(({ path }) => path === "/api/chat.postMessage")
      .map(({ body }) => (JSON.parse(body) as { channel: string }).channel),
  );
  // It is already Monday in the first time zone when the add-on turns to the next week.
  const monday = mondayOf(wall(world.now(), "Etc/GMT-14").slice(0, 10));
  for (const day of [monday, plus(monday, 2)])
    for (const user of active(world)) {
      const zone = user.id === NIA ? "Etc/GMT+12" : user.settings.timeZone;
      if (instant(day, "12:00:00", zone) <= world.now()) continue;
      // A day off that begins after the message changes nothing about this message.
      if (posts.some((post) => post.userId === user.id && post.day === day))
        continue;
      const listed = rows.find(
        ([on, name]) => on?.includes(day) && name === names.get(user.id),
      )?.[2];
      // Slack perhaps has this message, so the tab goes on saying that, whatever changes later.
      if (
        listed?.startsWith("Perhaps not sent to Slack") &&
        tried.has(`U${user.id}`)
      )
        continue;
      const approves = isAdmin(user) || (user.roles ?? []).length > 0;
      const why =
        day === monday || approves ? reason(world, user, day) : undefined;
      world.compared(Number(Boolean(why)), "a person without a reminder");
      // Without such a reason the table can still say what went wrong with Slack.
      if (
        why
          ? !listed?.toLowerCase().includes(why)
          : listed && !listed.includes("Slack")
      )
        return `${user.name} on ${day}: the reason is ${why}, but the tab shows ${listed}.`;
    }
}

export const invariants = defineInvariants({
  invariants: [
    {
      name: "nobody gets the same reminder twice",
      description:
        "One message to a person on a Monday and one on a Wednesday. When the answer of Slack is lost, the message counts as sent, because Slack may have it.",
      check: wrongMessage(
        "once",
        ({ posts }) => posts.filter(({ kept }) => kept).length,
        "a message that Slack has",
      ),
    },
    {
      name: "a reminder comes in the person's own morning",
      description:
        "On a Monday or a Wednesday, from 9:00 to 12:00 on the clock of the person's time zone. A reminder that could not go out by 12:00 is not sent later.",
      check: wrongMessage(
        "morning",
        ({ posts }) => posts.length,
        "a message that Slack got",
      ),
    },
    {
      name: "nobody gets a reminder on a day off",
      description:
        "A day off is a whole day of approved time off, a holiday of the person, or a day that is no working day in the person's profile. A pending request, half a day and some hours are no day off. Somebody whom an admin switched off gets no reminder, and on Monday nobody gets one for a week in which every day was a day off.",
      check: wrongMessage(
        "day off",
        ({ off }) => off,
        "a run of the job in the morning of somebody with a day off",
      ),
    },
    {
      name: "each reminder goes to a person who has something to do",
      description:
        "On Monday: a person whose timesheet of the last full week is neither open nor approved. The week starts on the day in the person's own profile, or in the workspace when the profile has none. A request for expenses alone is no timesheet. On Wednesday: the team managers or project managers who may approve an open timesheet. When there is none, or each of them has a day off, the owner and the admins.",
      check: wrongMessage(
        "receiver",
        ({ idle }) => idle,
        "a run of the job in the morning of somebody with nothing to do",
      ),
    },
    {
      name: "the tab names everybody without a reminder, and why",
      description:
        "For the Monday and the Wednesday of this week, until the morning is over: exactly the people whom the rules above leave out, each with the reason. On Wednesday only the people with a role that can approve timesheets. A deactivated person is not in the tab.",
      async check(world) {
        // One opening reads 20 profiles. So in a big workspace the list is right after some of them.
        for (let left = Math.ceil(active(world).length / 20); ; left--) {
          const wrong = await wrongRow(world);
          if (!wrong || left <= 1) return wrong;
        }
      },
    },
    {
      name: "the tab says when Slack takes no messages",
      description:
        "Without a token, or after Slack refused the saved one, the tab says so, because then nobody gets a reminder.",
      async check(world) {
        const { saved, refused } = run(world);
        const silent = !saved || refused;
        world.compared(Number(silent), "a token that is missing or refused");
        if (!silent) return;
        const { text } = await tab(world);
        if (!(saved ? /invalid_auth/ : /Slack is not connected/).test(text))
          return `The token is ${saved ? "refused" : "missing"}, but the tab says nothing: ${text.slice(0, 300)}`;
      },
    },
  ],
  settled: [
    {
      name: "everybody who has something to do gets the reminder",
      description:
        "In a week in which nothing changes, each person has exactly one message for each morning with something to do. One person whose profile Clockify refuses, or whose time zone nobody knows, keeps nobody else from it. A short fault of Slack costs nobody the reminder. When the job stands still for a whole morning, nobody gets a message for it later, and the tab names these people.",
      async check(world) {
        const { quiet, still, posts } = run(world);
        const { rows } = await tab(world);
        const names = labels(world);
        for (const day of [quiet!, plus(quiet!, 2)])
          for (const user of readable(world)) {
            const due = !reason(world, user, day) && busy(world, user, day);
            world.compared(Number(due), "a person who has something to do");
            const got = posts.filter(
              (post) =>
                post.kept && post.userId === user.id && post.day === day,
            ).length;
            const missed =
              still === instant(day, "09:00:00", user.settings.timeZone);
            const wanted = Number(due && !missed);
            if (got !== wanted)
              return `${user.name} got ${got} messages on ${weekday(day)} ${day}, not ${wanted}.`;
            if (
              due &&
              missed &&
              !rows.some(
                ([on, name, why]) =>
                  on?.includes(day) &&
                  name === names.get(user.id) &&
                  why?.includes("12:00"),
              )
            )
              return `The job stood still in the morning of ${day}, and the tab does not say that ${user.name} got no message.`;
          }
      },
    },
  ],
  async setup(world) {
    // The twin shows a request with time only when its entries have a project and no rate.
    records(world).entries.length = 0;
    slack(world);
    if (world.random.chance(0.8)) await connect(world);
    // The harness adds a manager of everybody. Without her, the admins get the reminder when Ana is away.
    const everywhere = active(world).find(
      ({ id, roles }) => roles?.length && world.everyday(id),
    );
    if (everywhere && world.random.chance(0.7))
      await turn(world, everywhere, "off");
  },
  async settle(world) {
    world.clock.clearFaults?.(() => true);
    const state = run(world);
    // Slack does not take the first message of this week. The next run sends it again.
    state.troubles.splice(0, state.troubles.length, "service_unavailable");
    await connect(world);
    // A Monday that starts nowhere before now, so nothing of its mornings has happened yet.
    state.quiet = plus(
      mondayOf(wall(world.now(), "Etc/GMT-14").slice(0, 10)),
      7,
    );
    const [monday, wednesday] = [state.quiet, plus(state.quiet, 2)] as const;
    // One person has a day off or a holiday in this week. Often one timesheet waits and one is approved. When the
    // manager is off on Wednesday, the admins get the reminder about her team.
    const { pick, chance } = world.random;
    const [ana, ivan, lea] = [ANA, IVAN, LEA].map((id) =>
      active(world).find((user) => user.id === id)!,
    ) as [User, User, User];
    const [away, off] = pick<readonly [User, string]>([
      [ana, wednesday],
      [ana, wednesday],
      [ana, monday],
      [ivan, monday],
      [lea, monday],
    ])!;
    if (chance(0.5)) await addHoliday(world, [off, off], away);
    else book(world, away, undefined, [off, off], "APPROVED");
    if (chance(0.7)) {
      const [one, other] = pick([
        [ivan, lea],
        [lea, ivan],
      ] as const)!;
      submit(world, one, state.quiet, "TIMESHEET", "PENDING");
      submit(world, other, state.quiet, "TIMESHEET", "APPROVED");
    }
    /** Whether somebody still waits for a reminder in this morning. */
    const waits = () =>
      inTheirMorning(world).some(
        ({ user, day }) =>
          !reason(world, user, day) &&
          busy(world, user, day) &&
          !state.posts.some(
            (post) => post.kept && post.userId === user.id && post.day === day,
          ),
      );
    for (const day of [monday, wednesday]) {
      const starts = readable(world)
        .filter(({ roles }) => day === monday || roles?.length)
        .map(({ settings }) => instant(day, "09:00:00", settings.timeZone));
      for (const start of [...new Set(starts)].sort((a, b) => a - b)) {
        // As in a real morning, a run comes every five minutes. In a big workspace one run takes only some people.
        let at = start;
        if (day === monday && start === Math.min(...starts) && chance(0.4)) {
          state.still = start;
          at += 3 * HOUR;
        }
        do {
          await runAt(world, at);
          at += 5 * MINUTE;
        } while (at < start + 3 * HOUR && waits());
      }
    }
  },
  steps: [
    {
      name: "a morning passes for somebody",
      weight: 5,
      async run(world) {
        const { timeZone } = world.random.pick(
          ours(readable(world), world),
        )!.settings;
        const day = nextMorning(world, timeZone);
        world.note(`the morning of ${day} in ${timeZone}`);
        for (const time of ["08:55:00", "09:05:00", "10:30:00", "12:00:00"])
          await runAt(world, instant(day, time, timeZone));
      },
    },
    {
      name: "somebody books time off, and it is approved",
      weight: 3,
      async run(world) {
        const user = somebody(world);
        const hours = world.random.pick<Hours>([
          undefined,
          undefined,
          undefined,
          "09-11",
          "09-13",
          "13-17",
        ]);
        const days = someDays(world, user);
        const requestId = book(world, user, hours, days, "PENDING");
        if (world.random.chance(0.8))
          await act(world, "timeOff.changeTimeOffRequestStatus", {
            requestId,
            status: "APPROVED",
          });
      },
    },
    {
      name: "a request for time off moves or is refused after all",
      async run(world) {
        const request = world.random.pick(
          records(world).timeOffRequests.filter(({ id }) => /^d/.test(id)),
        );
        if (!request) return;
        world.note(`changes ${request.id}`);
        const { timeUnit, timeOffPeriod } = request;
        // The twin moves the period of a request, but not the hours of a half day.
        if (timeOffPeriod.halfDay || world.random.chance(0.5))
          return act(world, "timeOff.changeTimeOffRequestStatus", {
            requestId: request.id,
            status: "REJECTED",
          });
        const user = active(world).find(({ id }) => id === request.userId)!;
        await act(world, "timeOff.update", {
          requestId: request.id,
          period: periodOf(
            timeUnit === "HOURS" ? "13-17" : undefined,
            someDays(world, user),
            user.settings.timeZone,
          ),
        });
      },
    },
    {
      name: "an admin adds a holiday, which sends no event",
      async run(world) {
        const user = world.random.pick(ours(readable(world), world))!;
        await addHoliday(
          world,
          someDays(world, user),
          world.random.chance(0.5) ? user : undefined,
        );
      },
    },
    {
      name: "an admin removes a holiday",
      async run(world) {
        const holiday = world.random.pick(records(world).holidays);
        if (holiday) await asAdmin(world, "DELETE", `/holidays/${holiday.id}`);
      },
    },
    {
      name: "an admin switches somebody off or on",
      async run(world) {
        const user = world.random.pick(ours(active(world), world))!;
        const off = run(world).switchedOff.has(user.id);
        await turn(world, user, off ? "on" : "off");
      },
    },
    {
      name: "somebody submits the timesheet of last week",
      weight: 2,
      run(world) {
        const { pick } = world.random;
        const user = somebody(world);
        const { timeZone } = user.settings;
        submit(
          world,
          user,
          nextMorning(world, timeZone, ["MONDAY"]),
          pick(["TIMESHEET", "TIMESHEET_AND_EXPENSE", "EXPENSE"])!,
          pick(["PENDING", "PENDING", "APPROVED", "REJECTED"])!,
        );
      },
    },
    {
      name: "an approver decides about a timesheet",
      async run(world) {
        const open = world.random.pick(
          records(world).approvals.filter(
            ({ status }) => status.state === "PENDING",
          ),
        );
        if (!open) return;
        const state = world.random.pick(["APPROVED", "REJECTED"])!;
        await act(world, "approvals.updateStatus", {
          approvalRequestId: open.id,
          state,
        });
        world.note(`${open.id} ${state}`);
      },
    },
    {
      name: "an admin changes a profile, which sends no event about it",
      async run(world) {
        const user = world.random.pick(ours(readable(world), world))!;
        const change = world.random.pick([
          { weekStart: world.random.pick(WEEKDAYS)! },
          { workingDays: WEEKDAYS.slice(world.random.int(4), 6) },
        ])!;
        await asAdmin(world, "PATCH", `/member-profile/${user.id}`, change);
        world.note(`${user.name} ${JSON.stringify(change)}`);
      },
    },
    {
      name: "Slack answers the next message with 200, but not with a success",
      weight: 2,
      run(world) {
        const trouble = world.random.pick<Trouble>([
          "broken-body",
          "internal_error",
          "service_unavailable",
        ])!;
        run(world).troubles.push(trouble);
        world.note(`Slack: ${trouble}`);
      },
    },
    {
      name: "Slack gets a new token, and an admin saves it later or never",
      async run(world) {
        const state = run(world);
        if (state.saved === state.valid) state.valid += "1";
        else await connect(world);
        world.note(`Slack takes ${state.valid}, saved is ${state.saved}`);
      },
    },
    {
      name: "the Worker starts again",
      run: (world) => world.restart({ crash: world.random.chance(0.5) }),
    },
  ],
  faults: [
    { kind: "webhook-repeat" },
    { kind: "webhook-lost" },
    { kind: "clockify-429" },
    { kind: "server-error" },
  ],
  emulator: () => ({
    seed: {
      users: (
        [
          [ANA, "Ana Lee", "Europe/Belgrade", [IVAN, LEA, OTHER]],
          [IVAN, "Ivan Petrov", "America/New_York", []],
          [LEA, "Lea Moss", "Pacific/Auckland", []],
          [NIA, "Nia Cole", "Mars/Olympus", []],
          [OMAR, "Omar Diaz", "UTC", []],
          [PIA, "Pia Holt", "UTC", [ANA]],
        ] as const
      ).map(([id, name, timeZone, team]) => ({
        id,
        name,
        email: `${name.split(" ")[0]!.toLowerCase()}@example.com`,
        status: "ACTIVE",
        settings: { timeZone, weekStart: "MONDAY" },
        memberships: [
          {
            targetId: "000000000000000000000001",
            membershipType: "WORKSPACE",
            membershipStatus: id === PIA ? "INACTIVE" : "ACTIVE",
          },
        ],
        roles: team.length
          ? [{ role: "TEAM_MANAGER", entities: team.map((id) => ({ id })) }]
          : [],
      })),
      memberProfiles: [
        { id: ANA, weekStart: "MONDAY" },
        // The middle of his last week lies outside the last week of somebody who starts on Monday.
        { id: IVAN, weekStart: "THURSDAY" },
        {
          id: LEA,
          weekStart: "WEDNESDAY",
          workingDays: ["TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY"],
        },
      ],
    },
  }),
  // Clockify refuses the profile of one person, always.
  transport: async (request, next) =>
    request.url.endsWith(`/member-profile/${OMAR}`)
      ? Response.json({ message: "Access Denied", code: 403 }, { status: 403 })
      : next(request),
});
