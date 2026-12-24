import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { OutsideAnswer } from "@apet97/clockify-addon-sdk/testing";
import { startTwin } from "./twin.js";

/*
 * Tests of what the README and the spec promise, written without a look at the add-on's code. They use the page as a
 * person does: they read its text and press its buttons by their names. Each expected time is worked out by hand from
 * the calendar and the clock of the person, and stands in UTC as month, day, hour and minute.
 */
type Row = Record<string, unknown>;
const BELGRADE = "Europe/Belgrade";
const NEW_YORK = "America/New_York";
const WEEKDAYS = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY"];

/** An event as a calendar service writes it. The times are on the clock of its zone; a day alone is a whole day. */
interface Event {
  readonly uid: string;
  readonly title: string;
  /** Such as `2026-12-07 10:00`, or `2026-12-07` for a whole day. */
  readonly start: string;
  /** The first moment after the event. For a whole day it is the day after the last one, as iCal says. */
  readonly end?: string;
  readonly zone?: string;
  readonly more?: readonly string[];
}
/** An event in Belgrade. An end of only a time is on the day of the start. */
const event = (
  uid: string,
  title: string,
  start: string,
  end?: string,
  ...more: string[]
): Event => ({
  uid,
  title,
  start,
  end: end?.length === 5 ? `${start.slice(0, 11)}${end}` : end,
  more,
});
const digits = (when: string) => when.replace(/[-:]/g, "").replace(" ", "T");
/** A property with a time, such as DTSTART;TZID=Europe/Belgrade:20261207T100000. */
const at = (name: string, when: string, zone = BELGRADE) =>
  when.includes(" ")
    ? zone === "UTC"
      ? `${name}:${digits(when)}00Z`
      : `${name};TZID=${zone}:${digits(when)}00`
    : `${name};VALUE=DATE:${digits(when)}`;
/** The rules of a zone, as a calendar service sends them with its events. */
const zoneRules = (
  zone: string,
  [winter, summer]: readonly [string, string],
  [spring, autumn]: readonly [string, string],
) => [
  "BEGIN:VTIMEZONE",
  `TZID:${zone}`,
  "BEGIN:DAYLIGHT",
  `TZOFFSETFROM:${winter}`,
  `TZOFFSETTO:${summer}`,
  spring,
  "END:DAYLIGHT",
  "BEGIN:STANDARD",
  `TZOFFSETFROM:${summer}`,
  `TZOFFSETTO:${winter}`,
  autumn,
  "END:STANDARD",
  "END:VTIMEZONE",
];
const ZONES = [
  ...zoneRules(
    BELGRADE,
    ["+0100", "+0200"],
    [
      "DTSTART:19700329T020000\r\nRRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU",
      "DTSTART:19701025T030000\r\nRRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU",
    ],
  ),
  ...zoneRules(
    NEW_YORK,
    ["-0500", "-0400"],
    [
      "DTSTART:20070311T020000\r\nRRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU",
      "DTSTART:20071104T020000\r\nRRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU",
    ],
  ),
];
const calendar = (events: readonly Event[]) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Example//Calendar//EN",
    ...ZONES,
    ...events.flatMap(({ uid, title, start, end, zone, more = [] }) => [
      "BEGIN:VEVENT",
      `UID:${uid}@example.com`,
      "DTSTAMP:20261001T000000Z",
      at("DTSTART", start, zone),
      ...(end ? [at("DTEND", end, zone)] : []),
      ...(title ? [`SUMMARY:${title}`] : []),
      ...more,
      "END:VEVENT",
    ]),
    "END:VCALENDAR",
    "",
  ]
    // A line has at most 75 characters. The rest of a longer one follows behind a space.
    .map((line) => line.replace(/.{75}(?=.)/g, "$&\r\n "))
    .join("\r\n");

const ENTITIES: Row = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };
/** The text that a person reads. */
const plain = (html: string) =>
  html
    .replace(/<(script|style|head)\b[\s\S]*?<\/\1>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(amp|lt|gt|quot|#39);/g, (_, name: string) =>
      String(ENTITIES[name]),
    )
    .replace(/\s+/g, " ")
    .trim();
const attribute = (tag: string, name: string) => {
  const found = new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
  return found === undefined ? undefined : plain(found);
};

interface Reply {
  readonly status: number;
  /** What the page then says to the person. */
  readonly text: string;
}
/** A page as a person has it open. It stays as it was drawn, also when the calendar or Clockify changes later. */
class Page {
  readonly text: string;
  constructor(
    readonly html: string,
    private readonly send: (path: string, body: Row) => Promise<Reply>,
  ) {
    this.text = plain(html);
  }
  /** The lines of the tables that have all these words. */
  lines(...words: readonly string[]) {
    return [...this.html.matchAll(/<tr\b[\s\S]*?<\/tr>/g)]
      .map(([html]) => ({ html, text: plain(html) }))
      .filter(({ text }) => words.every((word) => text.includes(word)));
  }
  /** The text of the one line with these words. */
  line(...words: readonly string[]) {
    const found = this.lines(...words);
    assert.equal(
      found.length,
      1,
      `One line has ${words.join(", ")}:\n${this.text}`,
    );
    return found[0]!.text;
  }
  /** Whether the page, or this part of it, has a button whose name starts so. */
  has(button: string, html = this.html) {
    return formsIn(html).some(({ name }) => name.startsWith(button));
  }
  /** Press the button whose name starts so, on the page or on the line with these words. */
  async press(button: string, line: readonly string[] = [], typed: Row = {}) {
    const html = line.length
      ? this.lines(...line)
          .map((row) => row.html)
          .join("")
      : this.html;
    const forms = formsIn(html).filter(({ name }) => name.startsWith(button));
    assert.equal(
      forms.length,
      1,
      `One button "${button}" ${line.join(", ")}:\n${this.text}`,
    );
    const { action, body } = forms[0]!;
    return this.send(action, { ...body, ...typed });
  }
}
/** The forms that act. The page's script sends each field as a list of its values. */
const formsIn = (html: string) =>
  [...html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)].flatMap(
    ([, head = "", inside = ""]) => {
      const action = attribute(head, "action");
      if (!action) return [];
      const body: Record<string, string[]> = {};
      for (const [tag] of inside.matchAll(/<input\b[^>]*>/g)) {
        const name = attribute(tag, "name");
        const box = /type="(checkbox|radio)"/.test(tag);
        if (name && (!box || /\schecked/.test(tag)))
          (body[name] ??= []).push(attribute(tag, "value") ?? "");
      }
      const [, name = ""] =
        /<button type="submit">([\s\S]*?)<\/button>/.exec(inside) ?? [];
      return [{ action, body, name: plain(name) }];
    },
  );

/** An office with two people, the owner and a member, who each have a calendar at a private address. */
async function office(t: TestContext, now: string) {
  /** Stands between the add-on and Clockify. A test can lose or refuse a request here. */
  const net: {
    pass?: (
      request: Request,
      next: (request: Request) => Promise<Response>,
    ) => Promise<Response>;
  } = {};
  const twin = await startTwin(t, {
    now,
    transport: (request, next) => net.pass?.(request, next) ?? next(request),
  });
  const { state } = twin.clock;
  const users = state.users as unknown as Row[];
  const [owner, member] = users.map(({ id }) => id as string) as [
    string,
    string,
  ];
  const projects = state.projects as unknown as Row[];
  const [A, B] = projects.map(({ id }) => id as string) as [string, string];
  Object.assign(projects[0]!, { billable: true });
  Object.assign(projects[1]!, { billable: false });
  const tag = state.tags[0]!.id as string;
  (state.entries as unknown[]).length = 0;

  /** What a person set in Clockify: the settings of the account, and the member profile that only admins can read. */
  function person(
    userId: string,
    {
      zone = BELGRADE,
      weekStart = "MONDAY",
      startOfDay = "09:00",
      workingDays = WEEKDAYS,
      workCapacity = "PT8H",
    }: Row = {},
  ) {
    const user = users.find(({ id }) => id === userId)!;
    user.settings = {
      ...(user.settings as Row),
      timeZone: zone,
      weekStart,
      myStartOfDay: startOfDay,
    };
    const profiles = state.memberProfiles as unknown as Row[];
    const old = profiles.findIndex(({ id }) => id === userId);
    if (old >= 0) profiles.splice(old, 1);
    profiles.push({ id: userId, weekStart, workingDays, workCapacity });
  }
  person(owner);
  person(member);

  /** What the calendar service answers at each address, by the name of the file. */
  const feeds: Record<string, () => OutsideAnswer> = {};
  twin.outside.answer = ({ path }) => feeds[path.slice(1)]?.() ?? 404;
  const serve = (name: string, ...events: readonly Event[]) => {
    const text = calendar(events);
    feeds[name] = () =>
      new Response(text, {
        headers: { "content-type": "text/calendar; charset=utf-8" },
      });
  };

  async function send(user: string, path: string, body: Row): Promise<Reply> {
    const reply = await twin.call(path, { method: "POST", user, body });
    const answer = reply.body as
      { message?: string; error?: unknown; errors?: Row } | undefined;
    return {
      status: reply.status,
      text: [
        answer?.message,
        answer?.error,
        ...Object.values(answer?.errors ?? {}),
      ]
        .filter((part) => typeof part === "string")
        .join(" "),
    };
  }
  /** The page as this person sees it now: this week, or the day or week that the person chose. */
  async function open(
    user: string,
    day?: string,
    span: "day" | "week" = "week",
  ) {
    const query = day ? `?${new URLSearchParams({ day, span })}` : "";
    const page = await twin.call(`/components/calendar${query}`, { user });
    assert.equal(page.status, 200, JSON.stringify(page.body));
    return new Page(String(page.body), (path, body) => send(user, path, body));
  }
  /** Type an address into the page. The name of the field stands only there. */
  async function connect(user: string, name: string, scheme = "https") {
    const page = await open(user);
    const field =
      /<input\b[^>]*type="password"[^>]*>/.exec(page.html)?.[0] ?? "";
    return send(user, "/actions/connect", {
      [attribute(field, "name")!]: [`${scheme}://calendar.example.com/${name}`],
    });
  }
  async function rule(
    user: string,
    keyword: string,
    project: string,
    more: Row = {},
  ) {
    const { status, text } = await send(user, "/actions/addRule", {
      keyword: [keyword],
      project: [project],
      ...more,
    });
    assert.equal(status, 200, text);
  }
  /** Accept the week or the day that has this day. */
  async function accept(
    user: string,
    day?: string,
    span: "day" | "week" = "week",
  ) {
    const page = await open(user, day, span);
    if (!page.has(`Accept this ${span}`)) return undefined;
    const reply = await page.press(`Accept this ${span}`);
    assert.equal(reply.status, 200, reply.text);
    return reply;
  }
  const rows = (user: string) =>
    (state.entries as unknown as Row[]).filter(({ userId }) => userId === user);
  const minute = (instant: unknown) =>
    String(instant).slice(5, 16).replace("T", " ");
  /** The entries of a person in Clockify, oldest first: start, end and description. A timer that runs is none yet. */
  const entries = (user: string) =>
    rows(user)
      .filter(({ timeInterval }) => (timeInterval as Row).end)
      .map(({ timeInterval, description }) => {
        const { start, end } = timeInterval as Row;
        return `${minute(start)} to ${minute(end)} ${String(description)}`;
      })
      .sort();
  const entry = (user: string, description: string) => {
    const found = rows(user).filter((row) => row.description === description);
    assert.equal(
      found.length,
      1,
      `One entry is ${description}: ${entries(user).join("; ")}`,
    );
    return found[0]!;
  };
  /** A person changes an entry in Clockify, with everything else as it is. */
  async function edit(user: string, id: unknown, change: Row) {
    const row = rows(user).find((row) => row.id === id)!;
    const { start, end } = row.timeInterval as Row;
    const { description, projectId, taskId, tagIds, billable } = row;
    const answer = await twin.clock
      .asUser(user, { settings: twin.clock.settings })
      .fetch(
        `${twin.clock.url}/workspaces/${twin.clock.workspaceId}/time-entries/${String(id)}`,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            start,
            end,
            description,
            projectId,
            taskId,
            tagIds,
            billable,
            ...change,
          }),
        },
      );
    assert.equal(answer.status, 200, await answer.text());
  }
  async function remove(user: string, id: unknown) {
    const answer = await twin.clock
      .asUser(user, { settings: twin.clock.settings })
      .fetch(
        `${twin.clock.url}/workspaces/${twin.clock.workspaceId}/time-entries/${String(id)}`,
        { method: "DELETE" },
      );
    assert.equal(answer.status, 204);
  }
  /** The add-on reads the working day of each person in its hourly job. */
  async function hour() {
    for (const { status, error } of await twin.runSchedules())
      assert.equal(status, "succeeded", error);
  }
  return {
    twin,
    net,
    owner,
    member,
    A,
    B,
    tag,
    person,
    feeds,
    serve,
    send,
    open,
    connect,
    rule,
    accept,
    rows,
    entries,
    entry,
    edit,
    remove,
    hour,
  };
}

const CALL = event("ann", "Call: Ann", "2026-12-08 10:00", "11:00");
const OLD_PLAN =
  "The calendar or Clockify changed since you opened this plan. Nothing was written. Check the new plan and accept it.";

test("The page shows what an accept will write; the accept writes exactly that, once, and only for the opened days.", async (t) => {
  const o = await office(t, "2026-12-07T08:00:00Z");
  const { owner, A, B, tag } = o;
  const events = (sunday: string): Event[] => [
    CALL,
    event(
      "night",
      "acme CALL at night",
      "2026-12-09 23:30",
      "2026-12-10 01:15",
    ),
    event("long", "Free call", "2026-12-11 12:00", "2026-12-12 12:00"),
    event("recall", "Recall the offer", "2026-12-08 13:00", "14:00"),
    event("moment", "Call: reminder", "2026-12-08 15:00", "15:00"),
    event("point", "Call: alarm", "2026-12-08 15:30"),
    {
      ...event("utc", "Call: in UTC", "2026-12-10 08:00", "08:45"),
      zone: "UTC",
    },
    event(
      "lasts",
      "Call: ninety minutes",
      "2026-12-10 14:00",
      undefined,
      "DURATION:PT1H30M",
    ),
    event(
      "off",
      "Call: cancelled",
      "2026-12-08 16:00",
      "17:00",
      "STATUS:CANCELLED",
    ),
    event("sunday", sunday, "2026-12-13 22:00", "2026-12-14 00:30"),
    event("monday", "Call: next week", "2026-12-14 00:30", "01:00"),
  ];
  o.serve("owner.ics", ...events("Call: Zoe"));
  assert.equal((await o.connect(owner, "owner.ics")).status, 200);
  await o.rule(owner, "call", A, { tags: [tag] });
  await o.rule(owner, "free call", B);

  const week = await o.open(owner);
  assert.match(
    week.line("Recall the offer"),
    /No rule matches, so it stays out of Clockify\./,
  );
  for (const title of ["Call: reminder", "Call: alarm"])
    assert.match(week.line(title), /It has no length, so it gets no entry\./);
  assert.equal(
    week.lines("Call: next week").length,
    0,
    "The first opening shows this week.",
  );
  assert.deepEqual(
    o.entries(owner),
    [],
    "Opening the page changes nothing in Clockify.",
  );

  // One day first, with one entry of its own.
  await o.accept(owner, "2026-12-08", "day");
  assert.deepEqual(o.entries(owner), ["12-08 09:00 to 12-08 10:00 Call: Ann"]);
  // That made the opened week old, so its button writes nothing. The same holds when the calendar or a rule changes.
  assert.equal(
    (await week.press("Accept this week (6 changes)")).text,
    OLD_PLAN,
  );
  const early = await o.open(owner);
  o.serve("owner.ics", ...events("Call: Sunday"));
  assert.equal(
    (await early.press("Accept this week (5 changes)")).text,
    OLD_PLAN,
  );
  const shown = await o.open(owner);
  await o.rule(owner, "call", B);
  assert.equal(
    (await shown.press("Accept this week (5 changes)")).text,
    OLD_PLAN,
  );
  await o.rule(owner, "call", A, { tags: [tag] });
  assert.equal(o.entries(owner).length, 1);

  // The person presses twice, and both requests arrive at the same moment.
  const rest = await o.open(owner);
  await Promise.all([
    rest.press("Accept this week (5 changes)"),
    rest.press("Accept this week (5 changes)"),
  ]);
  const all = [
    "12-08 09:00 to 12-08 10:00 Call: Ann",
    "12-09 22:30 to 12-10 00:15 acme CALL at night",
    "12-10 08:00 to 12-10 08:45 Call: in UTC",
    "12-10 13:00 to 12-10 14:30 Call: ninety minutes",
    "12-11 11:00 to 12-12 11:00 Free call",
    "12-13 21:00 to 12-13 23:30 Call: Sunday",
  ];
  assert.deepEqual(o.entries(owner), all);
  const ann = o.entry(owner, "Call: Ann"),
    free = o.entry(owner, "Free call");
  assert.deepEqual([ann.projectId, ann.tagIds, ann.billable], [A, [tag], true]);
  assert.deepEqual(
    [free.projectId, free.tagIds ?? [], free.billable],
    [B, [], false],
  );
  // The same button again, and the week again.
  await rest.press("Accept this week (5 changes)");
  await o.accept(owner);
  assert.deepEqual(o.entries(owner), all);
});

test("A rule matches whole words in any case, the longest keyword wins, and the same keyword again replaces the rule.", async (t) => {
  const o = await office(t, "2026-12-07T08:00:00Z");
  const { owner, A, B, tag } = o;
  const titled = (titles: readonly string[]) =>
    titles.map((title, index) => ({
      uid: `e${index}`,
      title,
      start: `2026-12-08 ${String(8 + index).padStart(2, "0")}:00`,
      end: `2026-12-08 ${String(8 + index).padStart(2, "0")}:30`,
    }));
  const bold = "acme <b>bold</b> & co";
  const titles = [
    "ACME: invoice",
    "Weekly acme design review",
    "Pacme run",
    "zeta or acme",
    "ÄRZTE treffen",
    "Kinderärzte",
    bold,
  ];
  o.serve("owner.ics", ...titled(titles));
  await o.connect(owner, "owner.ics");
  await o.rule(owner, "acme", A, { tags: [tag] });
  await o.rule(owner, "acme design", B);
  // As long as acme, and later in the alphabet.
  await o.rule(owner, "zeta", B);
  await o.rule(owner, "ärzte", A);
  await o.accept(owner);
  const projects = () =>
    Object.fromEntries(
      o
        .rows(owner)
        .map(({ description, projectId }) => [description, projectId]),
    );
  assert.deepEqual(projects(), {
    "ACME: invoice": A,
    "Weekly acme design review": B,
    "zeta or acme": A,
    "ÄRZTE treffen": A,
    [bold]: A,
  });
  // Anybody can invite the person, so the page shows a title as text.
  const page = await o.open(owner);
  assert.ok(page.lines(bold).length && !page.html.includes("<b>"), page.text);

  // The invoice gets a title without a rule, and keeps what it has. The rule for acme goes to the other project.
  o.serve("owner.ics", ...titled(["Invoice", ...titles.slice(1)]));
  await o.rule(owner, "acme", B);
  await o.accept(owner);
  assert.deepEqual(projects(), {
    Invoice: A,
    "Weekly acme design review": B,
    "zeta or acme": B,
    "ÄRZTE treffen": A,
    [bold]: B,
  });
  assert.deepEqual(o.entry(owner, "Invoice").tagIds, [tag]);

  // The title is the description, in one line and with at most 3,000 characters.
  o.serve(
    "owner.ics",
    event("e0", "", "2026-12-08 08:00", "08:30"),
    event("lines", "acme\\, first\\nsecond", "2026-12-09 08:00", "08:30"),
    event("long", `acme ${"x".repeat(4000)}`, "2026-12-10 08:00", "08:30"),
  );
  await o.accept(owner);
  const [none, lines, long] = o
    .entries(owner)
    .map((entry) => entry.slice("12-08 07:00 to 12-08 07:30 ".length));
  assert.deepEqual(
    [none, lines, long],
    ["(No title)", "acme, first second", `acme ${"x".repeat(2995)}`],
  );

  // There is room for 200 rules. The four above are among them, and each can still be replaced then.
  for (let n = 5; n <= 200; n++) await o.rule(owner, `word ${n}`, A);
  const more = await o.send(owner, "/actions/addRule", {
    keyword: ["one more"],
    project: [A],
  });
  assert.ok(
    more.status >= 400 && more.status < 500 && more.text,
    JSON.stringify(more),
  );
  await o.rule(owner, "zeta", A);
});

test("An all-day or longer event is one normal working day on each day that the person works.", async (t) => {
  const o = await office(t, "2026-12-07T08:00:00Z");
  const { owner, member, A, tag } = o;
  o.person(owner, {
    startOfDay: "08:30",
    workingDays: ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "SATURDAY"],
    workCapacity: "PT6H",
  });
  // The other person has no start of the day, no capacity and no working days, and lives in New York.
  o.person(member, {
    zone: NEW_YORK,
    startOfDay: undefined,
    workingDays: null,
    workCapacity: null,
  });
  o.twin.clock.configure({ settings: { workCapacity: "PT7H30M" } } as never);
  const fair = event("fair", "acme fair", "2026-12-10", "2026-12-15");
  const events = [
    fair,
    // From Monday 18:00 to Wednesday 12:00 in Belgrade.
    event("trip", "acme trip", "2026-12-07 18:00", "2026-12-09 12:00"),
    event("call", "acme call", "2026-12-11 10:00", "11:00"),
    // From Thursday to the midnight before Saturday, and one whole day without an end.
    event("sprint", "acme sprint", "2026-12-10 09:00", "2026-12-12 00:00"),
    event("visit", "acme visit", "2026-12-08"),
  ];
  for (const [user, name] of [
    [owner, "owner.ics"],
    [member, "member.ics"],
  ] as const) {
    o.serve(name, ...events);
    await o.connect(user, name);
    await o.rule(user, "acme", A, { tags: [tag] });
  }
  const waiting =
    "The add-on reads your working day now. Open the page again in a minute.";
  if ((await o.open(owner)).text.includes(waiting)) {
    await o.accept(owner);
    assert.deepEqual(
      o.entries(owner),
      ["12-11 09:00 to 12-11 10:00 acme call"],
      "All-day events wait.",
    );
  }
  await o.hour();
  const week = await o.open(owner);
  assert.ok(!week.text.includes(waiting));
  for (const day of ["2026-12-11", "2026-12-13"])
    assert.match(
      week.line("acme fair", day),
      /You do not work on this day, so it gets no entry\./,
    );
  // Each day has its own button.
  await week.press("Leave out", ["acme trip", "2026-12-08"]);
  await o.accept(owner);
  // 8:30 to 14:30 in Belgrade.
  assert.deepEqual(o.entries(owner), [
    "12-07 07:30 to 12-07 13:30 acme trip",
    "12-08 07:30 to 12-08 13:30 acme visit",
    "12-09 07:30 to 12-09 13:30 acme trip",
    "12-10 07:30 to 12-10 13:30 acme fair",
    "12-10 07:30 to 12-10 13:30 acme sprint",
    "12-11 09:00 to 12-11 10:00 acme call",
    "12-12 07:30 to 12-12 13:30 acme fair",
  ]);
  await o.accept(owner, "2026-12-14");
  assert.deepEqual(o.entries(owner).slice(7), [
    "12-14 07:30 to 12-14 13:30 acme fair",
  ]);
  // The fair gets a title without a rule, and one more day. This day takes the project and the tag of the day before.
  o.serve(
    "owner.ics",
    { ...fair, title: "Exhibition", end: "2026-12-16" },
    ...events.slice(1),
  );
  await o.accept(owner, "2026-12-14");
  assert.deepEqual(o.entries(owner).slice(7), [
    "12-14 07:30 to 12-14 13:30 Exhibition",
    "12-15 07:30 to 12-15 13:30 Exhibition",
  ]);
  assert.ok(
    o
      .rows(owner)
      .every(
        ({ projectId, tagIds }) => projectId === A && String(tagIds) === tag,
      ),
  );

  // 9:00 to 16:30 in New York, from Monday to Friday. The trip is from Monday 12:00 to Wednesday 6:00 there.
  await o.accept(member);
  assert.deepEqual(o.entries(member), [
    "12-07 14:00 to 12-07 21:30 acme trip",
    "12-08 14:00 to 12-08 21:30 acme trip",
    "12-08 14:00 to 12-08 21:30 acme visit",
    "12-09 14:00 to 12-09 21:30 acme trip",
    "12-10 14:00 to 12-10 21:30 acme fair",
    "12-10 14:00 to 12-10 21:30 acme sprint",
    "12-11 09:00 to 12-11 10:00 acme call",
    "12-11 14:00 to 12-11 21:30 acme fair",
    "12-11 14:00 to 12-11 21:30 acme sprint",
  ]);
});

test("Each event and each repeat of a series is on the day and at the hour of the person's own clock, also when the clocks change.", async (t) => {
  // In Belgrade it is already Monday 19 October, half past midnight.
  const o = await office(t, "2026-10-18T22:30:00Z");
  const { owner, member, A } = o;
  o.person(member, { zone: NEW_YORK, weekStart: "SUNDAY" });
  const october: Event[] = [
    // Belgrade leaves summer time on Sunday 25 October, New York a week later.
    event(
      "standup",
      "acme standup",
      "2026-10-19 09:30",
      "10:00",
      "RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;COUNT=6",
    ),
    {
      ...event(
        "york",
        "acme New York",
        "2026-10-20 10:00",
        "11:00",
        "RRULE:FREQ=WEEKLY;COUNT=2",
      ),
      zone: NEW_YORK,
    },
    event("release", "acme release", "2026-10-25 01:30", "03:30"),
    event("fair", "acme fair", "2026-10-23", "2026-10-27"),
  ];
  o.serve("owner.ics", ...october);
  o.serve(
    "member.ics",
    {
      ...event("late", "acme Sunday", "2026-10-25 20:00", "21:00"),
      zone: NEW_YORK,
    },
    {
      ...event("saturday", "acme Saturday", "2026-10-31 21:00", "22:00"),
      zone: NEW_YORK,
    },
    {
      ...event("next", "acme next week", "2026-11-01 09:00", "10:00"),
      zone: NEW_YORK,
    },
  );
  for (const [user, name] of [
    [owner, "owner.ics"],
    [member, "member.ics"],
  ] as const) {
    await o.connect(user, name);
    await o.rule(user, "acme", A);
  }
  await o.hour();
  await o.accept(owner);
  const first = [
    "10-19 07:30 to 10-19 08:00 acme standup",
    "10-20 14:00 to 10-20 15:00 acme New York",
    "10-21 07:30 to 10-21 08:00 acme standup",
    "10-23 07:00 to 10-23 15:00 acme fair",
    "10-23 07:30 to 10-23 08:00 acme standup",
    "10-24 23:30 to 10-25 02:30 acme release",
  ];
  assert.deepEqual(o.entries(owner), first);
  await o.accept(owner, "2026-10-26");
  assert.deepEqual(o.entries(owner), [
    ...first,
    "10-26 08:00 to 10-26 16:00 acme fair",
    "10-26 08:30 to 10-26 09:00 acme standup",
    "10-27 14:00 to 10-27 15:00 acme New York",
    "10-28 08:30 to 10-28 09:00 acme standup",
    "10-30 08:30 to 10-30 09:00 acme standup",
  ]);
  // A week from Sunday 25 to Saturday 31 October in New York.
  await o.accept(member, "2026-10-28");
  assert.deepEqual(o.entries(member), [
    "10-26 00:00 to 10-26 01:00 acme Sunday",
    "11-01 01:00 to 11-01 02:00 acme Saturday",
  ]);

  // The kinds of repeats, in the week from Monday 30 November to Sunday 6 December.
  const series = (title: string, start: string, ...more: string[]): Event => ({
    uid: title.replaceAll(" ", "-"),
    title: `acme ${title}`,
    start: `${start} 10:00`,
    end: `${start} 10:30`,
    more,
  });
  o.serve(
    "owner.ics",
    ...october,
    series("each third day", "2026-11-20", "RRULE:FREQ=DAILY;INTERVAL=3"),
    series("five days", "2026-11-27", "RRULE:FREQ=DAILY;COUNT=5"),
    series(
      "every other week",
      "2026-11-17",
      "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH",
    ),
    series(
      "until Wednesday",
      "2026-11-18",
      "RRULE:FREQ=WEEKLY;UNTIL=20261202T090000Z",
    ),
    series(
      "until Tuesday",
      "2026-11-18",
      "RRULE:FREQ=WEEKLY;UNTIL=20261201T225959Z",
    ),
    series(
      "last of the month",
      "2026-01-31",
      "RRULE:FREQ=MONTHLY;BYMONTHDAY=-1",
    ),
    series("only on a 31st", "2026-01-31", "RRULE:FREQ=MONTHLY;BYMONTHDAY=31"),
    series(
      "on 30 February",
      "2026-02-28",
      "RRULE:FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30",
    ),
    series("first Friday", "2026-01-02", "RRULE:FREQ=MONTHLY;BYDAY=1FR"),
    series(
      "first working day",
      "2026-01-01",
      "RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1",
    ),
    series("each year", "2020-12-05", "RRULE:FREQ=YEARLY"),
    series(
      "in December",
      "2025-12-04",
      "RRULE:FREQ=YEARLY;BYMONTH=12;BYDAY=1TH",
    ),
    series(
      "with changes",
      "2026-11-30",
      "RRULE:FREQ=DAILY;COUNT=3",
      "EXDATE;TZID=Europe/Belgrade:20261201T100000",
      "RDATE;TZID=Europe/Belgrade:20261205T100000",
    ),
    {
      ...series(
        "with changes",
        "2026-12-04",
        "RECURRENCE-ID;TZID=Europe/Belgrade:20261202T100000",
      ),
      start: "2026-12-04 15:00",
      end: "2026-12-04 16:00",
    },
  );
  await o.accept(owner, "2026-11-30");
  assert.deepEqual(o.entries(owner).slice(first.length + 5), [
    "11-30 09:00 to 11-30 09:30 acme five days",
    "11-30 09:00 to 11-30 09:30 acme last of the month",
    "11-30 09:00 to 11-30 09:30 acme with changes",
    "12-01 09:00 to 12-01 09:30 acme every other week",
    "12-01 09:00 to 12-01 09:30 acme first working day",
    "12-01 09:00 to 12-01 09:30 acme five days",
    "12-02 09:00 to 12-02 09:30 acme each third day",
    "12-02 09:00 to 12-02 09:30 acme until Wednesday",
    "12-03 09:00 to 12-03 09:30 acme every other week",
    "12-03 09:00 to 12-03 09:30 acme in December",
    "12-04 09:00 to 12-04 09:30 acme first Friday",
    "12-04 14:00 to 12-04 15:00 acme with changes",
    "12-05 09:00 to 12-05 09:30 acme each third day",
    "12-05 09:00 to 12-05 09:30 acme each year",
    "12-05 09:00 to 12-05 09:30 acme with changes",
  ]);
});

test("An event that moves, changes or goes in the calendar changes its one entry, from the old and from the new week.", async (t) => {
  const o = await office(t, "2026-12-07T08:00:00Z");
  const { owner, A, B } = o;
  const eve = event("eve", "Call: Eve", "2026-12-11 14:00", "2026-12-11 15:00");
  const gus = event("gus", "Call: Gus", "2026-12-12 10:00", "2026-12-12 11:00");
  o.serve(
    "owner.ics",
    event("ann", "Call: Ann", "2026-12-08 10:00", "2026-12-08 11:00"),
    event("ben", "Call: Ben", "2026-12-09 14:00", "2026-12-09 15:00"),
    event("cleo", "Call: Cleo", "2026-12-10 09:00", "2026-12-10 10:00"),
    event("dora", "Call: Dora", "2026-12-11 09:00", "2026-12-11 10:00"),
    gus,
    eve,
  );
  await o.connect(owner, "owner.ics");
  await o.rule(owner, "call", A);
  await o.accept(owner);
  const ids = Object.fromEntries(
    o.rows(owner).map(({ description, id }) => [description, id]),
  );

  // Ann and Ben go to the next week, Cleo gets shorter and another title, Dora goes and Gus is cancelled. Eve stays.
  const later = [
    event("ann", "Call: Ann", "2026-12-15 12:00", "2026-12-15 13:00"),
    event("ben", "Call: Ben", "2026-12-17 14:00", "2026-12-17 15:00"),
    event(
      "cleo",
      "Call: Cleo and Finn",
      "2026-12-10 09:00",
      "2026-12-10 09:30",
    ),
    { ...gus, more: ["STATUS:CANCELLED"] },
    eve,
  ];
  o.serve("owner.ics", ...later);
  const before = o.entries(owner);
  const week = await o.open(owner);
  assert.match(
    week.line("Call: Ann"),
    /The entry moves from 2026-12-08 to 2026-12-15\./,
  );
  for (const name of ["Call: Dora", "Call: Gus"])
    assert.match(week.line(name), /Deleted/);
  assert.deepEqual(
    o.entries(owner),
    before,
    "The page shows the changes first.",
  );
  await week.press("Accept this week (5 changes)");
  const moved = [
    "12-10 08:00 to 12-10 08:30 Call: Cleo and Finn",
    "12-11 13:00 to 12-11 14:00 Call: Eve",
    "12-15 11:00 to 12-15 12:00 Call: Ann",
    "12-17 13:00 to 12-17 14:00 Call: Ben",
  ];
  assert.deepEqual(o.entries(owner), moved);
  assert.deepEqual(
    [
      o.entry(owner, "Call: Ann").id,
      o.entry(owner, "Call: Ben").id,
      o.entry(owner, "Call: Cleo and Finn").id,
    ],
    [ids["Call: Ann"], ids["Call: Ben"], ids["Call: Cleo"]],
    "They are the same entries, and no new ones.",
  );
  await o.accept(owner, "2026-12-14");
  await o.accept(owner);
  assert.deepEqual(o.entries(owner), moved, "Another accept changes nothing.");

  // Ann comes back to this week and Eve goes to the next one: this time the week that gets the entry is accepted.
  o.serve(
    "owner.ics",
    event("ann", "Call: Ann", "2026-12-09 10:00", "2026-12-09 11:00"),
    later[1]!,
    later[2]!,
    event("eve", "Call: Eve", "2026-12-18 14:00", "2026-12-18 15:00"),
  );
  await o.accept(owner, "2026-12-14");
  assert.ok(o.entries(owner).includes("12-18 13:00 to 12-18 14:00 Call: Eve"));
  await o.accept(owner);
  assert.deepEqual(o.entries(owner), [
    "12-09 09:00 to 12-09 10:00 Call: Ann",
    "12-10 08:00 to 12-10 08:30 Call: Cleo and Finn",
    "12-17 13:00 to 12-17 14:00 Call: Ben",
    "12-18 13:00 to 12-18 14:00 Call: Eve",
  ]);
  assert.equal(o.entry(owner, "Call: Ann").id, ids["Call: Ann"]);

  // A new rule changes an entry too, with the next accept and not before it.
  await o.rule(owner, "call", B);
  assert.ok(o.rows(owner).every(({ projectId }) => projectId === A));
  await o.accept(owner);
  const { projectId, billable } = o.entry(owner, "Call: Ann");
  assert.deepEqual(
    [projectId, billable],
    [B, false],
    "The entry is billable when its project is.",
  );
});

test("An edit in Clockify wins over every later change of the event, and an entry that the person deleted stays away until they bring it in.", async (t) => {
  const o = await office(t, "2026-12-07T08:00:00Z");
  const { owner, A, B, tag } = o;
  const names = ["Ann", "Ben", "Cleo", "Dora", "Eve", "Finn", "Gus"];
  /** One call each: the first five at 10:00 from Tuesday to Saturday, the others at 13:00 from Tuesday on. */
  const calls = (first: number, ...without: string[]) =>
    names.flatMap((name, index) => {
      const day = `2026-12-${String(first + (index % 5)).padStart(2, "0")}`;
      const [start, end] = index < 5 ? ["10:00", "11:00"] : ["13:00", "14:00"];
      return without.includes(name)
        ? []
        : [event(name, `Call: ${name}`, `${day} ${start}`, `${day} ${end}`)];
    });
  o.serve("owner.ics", ...calls(8));
  await o.connect(owner, "owner.ics");
  await o.rule(owner, "call", A);
  // The person logged the call with Eve before the add-on came.
  const own = await o.twin.user("POST", "/time-entries", {
    start: "2026-12-12T09:00:00Z",
    end: "2026-12-12T10:00:00Z",
    description: "Call: Eve",
    projectId: A,
    billable: true,
  });
  assert.equal(own.status, 201, JSON.stringify(own.body));
  const timer = await o.twin.user("POST", "/time-entries", {
    start: "2026-12-07T07:30:00Z",
    description: "Now",
    projectId: A,
  });
  assert.equal(timer.status, 201, JSON.stringify(timer.body));
  await o.accept(owner);
  assert.equal(o.entries(owner).length, 7, "The call with Eve is there once.");

  await o.edit(owner, o.entry(owner, "Call: Ann").id, {
    description: "Prices with Ann",
  });
  await o.edit(owner, o.entry(owner, "Call: Ben").id, {
    end: "2026-12-09T10:45:00Z",
  });
  await o.edit(owner, o.entry(owner, "Call: Cleo").id, { projectId: B });
  await o.remove(owner, o.entry(owner, "Call: Dora").id);
  await o.edit(owner, o.entry(owner, "Call: Finn").id, { tagIds: [tag] });
  // What the person sets in these two fields stays, and the entry goes on with its event.
  const field = await o.twin.user("POST", "/custom-fields", {
    name: "State",
    type: "TXT",
    status: "VISIBLE",
    entityType: "TIMEENTRY",
  });
  assert.equal(field.status, 201, JSON.stringify(field.body));
  await o.edit(owner, o.entry(owner, "Call: Gus").id, {
    billable: false,
    customFields: [{ customFieldId: field.body.id, value: "Paid" }],
  });
  const edited = [
    "12-08 09:00 to 12-08 10:00 Prices with Ann",
    "12-08 12:00 to 12-08 13:00 Call: Finn",
    "12-09 09:00 to 12-09 10:45 Call: Ben",
    "12-09 12:00 to 12-09 13:00 Call: Gus",
    "12-10 09:00 to 12-10 10:00 Call: Cleo",
    "12-12 09:00 to 12-12 10:00 Call: Eve",
  ];
  assert.deepEqual(o.entries(owner), edited);
  assert.match(
    (await o.open(owner)).line("Call: Ben"),
    /You changed this entry in Clockify, so it stays as it is\./,
  );
  await o.accept(owner);
  assert.deepEqual(
    o.entries(owner),
    edited,
    "The calendar is the same, and so are the entries.",
  );

  // Everything moves by a week. Then Cleo and Eve go.
  o.serve("owner.ics", ...calls(15));
  for (const day of ["2026-12-07", "2026-12-14", "2026-12-07"])
    await o.accept(owner, day);
  o.serve("owner.ics", ...calls(15, "Cleo", "Eve"));
  for (const day of ["2026-12-07", "2026-12-14", "2026-12-07"])
    await o.accept(owner, day);
  // The entry of Eve was never the add-on's. Her event moved, so it can have got an entry, which went with it.
  const after = [
    ...edited.filter((entry) => !entry.endsWith("Gus")),
    "12-16 12:00 to 12-16 13:00 Call: Gus",
  ];
  assert.deepEqual(o.entries(owner), after);
  assert.equal(o.entry(owner, "Call: Cleo").projectId, B);
  assert.equal(o.entry(owner, "Call: Eve").id, own.body.id);
  assert.deepEqual(o.entry(owner, "Call: Finn").tagIds, [tag]);
  const gus = o.entry(owner, "Call: Gus");
  assert.deepEqual(
    [gus.billable, (gus.customFieldValues as Row[]).map(({ value }) => value)],
    [false, ["Paid"]],
  );
  assert.equal(
    (o.entry(owner, "Now").timeInterval as Row).end,
    null,
    "The timer runs on.",
  );

  // The entry of Dora comes back only when the person asks for it, on the day of the event now.
  await (await o.open(owner, "2026-12-14")).press("Bring in", ["Call: Dora"]);
  await o.accept(owner, "2026-12-14");
  assert.deepEqual(o.entries(owner), [
    ...after,
    "12-18 09:00 to 12-18 10:00 Call: Dora",
  ]);
});

test("A series keeps one entry for each event when one of them or the whole series moves, and what a person left out stays out.", async (t) => {
  const o = await office(t, "2026-12-07T08:00:00Z");
  const { owner, A } = o;
  const review = (time: string, ...more: string[]): Event => ({
    uid: "review",
    title: "acme review",
    start: `2026-12-07 ${time}`,
    end: `2026-12-07 ${time.slice(0, 3)}30`,
    more: ["RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4", ...more],
  });
  const plan = (day: string, time: string): Event => ({
    uid: "plan",
    title: "acme plan",
    start: `${day} ${time}`,
    end: `${day} ${time.slice(0, 3)}30`,
    more: ["RRULE:FREQ=WEEKLY;COUNT=2"],
  });
  const lunch = (day: string, time: string): Event => ({
    uid: "lunch",
    title: "acme lunch",
    start: `${day} ${time}`,
    end: `${day} ${time.slice(0, 3)}45`,
    more: ["RRULE:FREQ=WEEKLY;COUNT=2"],
  });
  const rent = (day: string): Event => ({
    uid: "rent",
    title: "acme rent",
    start: `${day} 15:00`,
    end: `${day} 15:30`,
    more: ["RRULE:FREQ=MONTHLY;COUNT=2"],
  });
  o.serve(
    "owner.ics",
    review("09:00"),
    plan("2026-12-08", "08:00"),
    lunch("2026-12-10", "12:00"),
    rent("2026-12-08"),
  );
  await o.connect(owner, "owner.ics");
  await o.rule(owner, "acme", A);
  for (const day of ["2026-12-07", "2026-12-14"]) {
    await (await o.open(owner, day)).press("Leave out", ["acme lunch"]);
    await o.accept(owner, day);
  }
  assert.deepEqual(o.entries(owner), [
    "12-07 08:00 to 12-07 08:30 acme review",
    "12-08 07:00 to 12-08 07:30 acme plan",
    "12-08 14:00 to 12-08 14:30 acme rent",
    "12-09 08:00 to 12-09 08:30 acme review",
    "12-14 08:00 to 12-14 08:30 acme review",
    "12-15 07:00 to 12-15 07:30 acme plan",
    "12-16 08:00 to 12-16 08:30 acme review",
  ]);
  const ids = o
    .rows(owner)
    .map(({ id }) => id)
    .sort();

  // One review moves to Thursday, the one of the next Monday goes and the last one is cancelled. The whole plan moves to Wednesday at 10, the
  // whole lunch to Friday, and the monthly rent from the 8th to the 17th.
  o.serve(
    "owner.ics",
    review("09:00", "EXDATE;TZID=Europe/Belgrade:20261214T090000"),
    event(
      "review",
      "acme review",
      "2026-12-10 11:00",
      "11:30",
      "RECURRENCE-ID;TZID=Europe/Belgrade:20261209T090000",
    ),
    event(
      "review",
      "acme review",
      "2026-12-16 09:00",
      "09:30",
      "RECURRENCE-ID;TZID=Europe/Belgrade:20261216T090000",
      "STATUS:CANCELLED",
    ),
    plan("2026-12-09", "10:00"),
    lunch("2026-12-11", "12:00"),
    rent("2026-12-17"),
  );
  for (const day of ["2026-12-07", "2026-12-14", "2026-12-07"])
    await o.accept(owner, day);
  assert.deepEqual(o.entries(owner), [
    "12-07 08:00 to 12-07 08:30 acme review",
    "12-09 09:00 to 12-09 09:30 acme plan",
    "12-10 10:00 to 12-10 10:30 acme review",
    "12-16 09:00 to 12-16 09:30 acme plan",
    "12-17 14:00 to 12-17 14:30 acme rent",
  ]);
  assert.ok(
    o.rows(owner).every(({ id }) => ids.includes(id)),
    "The entries move, and no new one comes.",
  );

  // Bring in takes one lunch back.
  await (await o.open(owner)).press("Bring in", ["acme lunch"]);
  for (const day of ["2026-12-07", "2026-12-14"]) await o.accept(owner, day);
  assert.deepEqual(
    o.entries(owner).filter((entry) => entry.endsWith("lunch")),
    ["12-11 11:00 to 12-11 11:45 acme lunch"],
  );
});

test("A series that goes to other weeks, or that a calendar splits, has one entry for each event and none for the old ones.", async (t) => {
  const o = await office(t, "2026-12-07T08:00:00Z");
  const { owner, A } = o;
  const weekly = (
    uid: string,
    title: string,
    start: string,
    end: string,
    rule: string,
  ): Event => ({
    uid,
    title,
    start,
    end,
    more: [`RRULE:FREQ=WEEKLY;${rule}`],
  });
  const weeks = ["2026-12-07", "2026-12-14", "2026-12-21", "2026-12-28"];
  o.serve(
    "owner.ics",
    weekly(
      "course",
      "acme course",
      "2026-12-08 09:00",
      "2026-12-08 10:00",
      "COUNT=2",
    ),
    weekly(
      "jour",
      "acme jour fixe",
      "2026-12-10 09:00",
      "2026-12-10 10:00",
      "COUNT=3",
    ),
  );
  await o.connect(owner, "owner.ics");
  await o.rule(owner, "acme", A);
  for (const day of weeks) await o.accept(owner, day);
  const first = o.entries(owner);
  assert.equal(first.length, 5);

  // The course starts two weeks later. "This and all following" of the jour fixe go to 11:00 from the second week on:
  // the calendar ends the first series and makes a new one.
  o.serve(
    "owner.ics",
    weekly(
      "course",
      "acme course",
      "2026-12-22 09:00",
      "2026-12-22 10:00",
      "COUNT=2",
    ),
    weekly(
      "jour",
      "acme jour fixe",
      "2026-12-10 09:00",
      "2026-12-10 10:00",
      "UNTIL=20261216T225959Z",
    ),
    weekly(
      "jour_R20261217T080000",
      "acme jour fixe",
      "2026-12-17 11:00",
      "2026-12-17 12:00",
      "COUNT=2",
    ),
  );
  for (const day of [...weeks, ...weeks]) await o.accept(owner, day);
  assert.deepEqual(o.entries(owner), [
    "12-10 08:00 to 12-10 09:00 acme jour fixe",
    "12-17 10:00 to 12-17 11:00 acme jour fixe",
    "12-22 08:00 to 12-22 09:00 acme course",
    "12-24 10:00 to 12-24 11:00 acme jour fixe",
    "12-29 08:00 to 12-29 09:00 acme course",
  ]);

  // The later part gets a rule that the add-on cannot read. The entries of both parts stay, although the first one moves.
  const split = o.entries(owner);
  o.serve(
    "owner.ics",
    weekly(
      "course",
      "acme course",
      "2026-12-22 09:00",
      "2026-12-22 10:00",
      "COUNT=2",
    ),
    weekly(
      "jour",
      "acme jour fixe",
      "2026-12-10 08:00",
      "2026-12-10 09:00",
      "UNTIL=20261216T225959Z",
    ),
    weekly(
      "jour_R20261217T080000",
      "acme jour fixe",
      "2026-12-17 12:00",
      "2026-12-17 13:00",
      "COUNT=2;BYHOUR=12",
    ),
  );
  assert.match(
    (await o.open(owner)).text,
    /Events that the add-on cannot read .*acme jour fixe/,
  );
  for (const day of weeks) await o.accept(owner, day);
  assert.deepEqual(o.entries(owner), split);
});

test("Each person sees and imports only their own calendar, and nobody else reads its address, titles, rules or plan.", async (t) => {
  const o = await office(t, "2026-12-07T08:00:00Z");
  const { owner, member, A, B } = o;
  // Both have the same meeting, with one ID, as an invitation gives it. The owner is also the admin.
  const meeting = event("id-1", "acme meeting", "2026-12-08 10:00", "11:00");
  o.serve(
    "owner-secret-1.ics",
    meeting,
    event("id-2", "acme golf", "2026-12-09 10:00", "11:00"),
  );
  o.serve(
    "member-secret-2.ics",
    meeting,
    event("id-3", "Doctor Strange", "2026-12-10 10:00", "11:00"),
  );
  await o.connect(owner, "owner-secret-1.ics");
  await o.connect(member, "member-secret-2.ics");
  await o.rule(owner, "acme", A);
  await o.rule(member, "acme", B);
  await o.rule(member, "strange", B);

  const mine = await o.open(owner),
    theirs = await o.open(member);
  assert.match(mine.line("acme golf"), /2026-12-09/);
  assert.match(theirs.line("Doctor Strange"), /2026-12-10/);
  assert.doesNotMatch(
    mine.text,
    /strange/i,
    "An admin sees no other calendar and no other rule.",
  );
  assert.doesNotMatch(theirs.text, /golf/);
  for (const page of [mine, theirs])
    assert.doesNotMatch(page.html, /secret-\d|calendar\.example\.com/);

  // The owner presses the buttons of the member's page.
  const asOwner = new Page(theirs.html, (path, body) =>
    o.send(owner, path, body),
  );
  await asOwner.press("Accept this week");
  await asOwner.press("Leave out", ["Doctor Strange"]);
  await o.send(owner, "/actions/removeRule", { keyword: ["strange"] });
  assert.deepEqual(
    [o.entries(owner), o.entries(member)],
    [[], []],
    "The plan of the member is not the owner's.",
  );
  assert.equal(
    (await o.open(member)).text,
    theirs.text,
    "And the page of the member stays as it was.",
  );

  await o.accept(member);
  assert.deepEqual(
    o.entries(owner),
    [],
    "The member's accept writes for the member alone.",
  );
  await o.accept(owner);
  assert.deepEqual(o.entries(member), [
    "12-08 09:00 to 12-08 10:00 acme meeting",
    "12-10 09:00 to 12-10 10:00 Doctor Strange",
  ]);
  assert.deepEqual(o.entries(owner), [
    "12-08 09:00 to 12-08 10:00 acme meeting",
    "12-09 09:00 to 12-09 10:00 acme golf",
  ]);
  assert.deepEqual(
    [
      o.entry(member, "acme meeting").projectId,
      o.entry(owner, "acme meeting").projectId,
    ],
    [B, A],
  );
  // The meeting moves for the owner only.
  o.serve("owner-secret-1.ics", {
    ...meeting,
    start: "2026-12-08 12:00",
    end: "2026-12-08 13:00",
  });
  await o.accept(owner);
  await o.accept(member);
  assert.deepEqual(o.entries(owner), [
    "12-08 11:00 to 12-08 12:00 acme meeting",
  ]);
  assert.equal(o.entries(member).length, 2);

  // What the database holds, as text.
  const { db } = o.twin;
  const kept: string[] = [];
  for (const { name } of await db!.run({
    sql: "SELECT name FROM sqlite_master WHERE type = 'table'",
    params: [],
  } as never))
    kept.push(
      JSON.stringify(
        await db!.run({
          sql: `SELECT * FROM "${String(name)}"`,
          params: [],
        } as never),
        (_, value: unknown) =>
          typeof value === "bigint" ? String(value) : value,
      ),
    );
  assert.ok(
    kept.join("").includes(member),
    "The rows of the member were read.",
  );
  assert.doesNotMatch(
    // Encrypted text is random, so it can hold a short word such as "golf" by chance.
    kept.join("\n").replace(/enc:v2::[\w+/=:-]+/g, "encrypted"),
    /doctor|golf|meeting|secret-\d|calendar\.example\.com/i,
  );
});

test("No entry gets lost or doubled while the calendar cannot be read, or when the person changes to a new address, another calendar or none.", async (t) => {
  const o = await office(t, "2026-12-07T08:00:00Z");
  const { owner, A } = o;
  const weekly = (rule: string): Event => ({
    uid: "ben",
    title: "Call: Ben",
    start: "2026-12-09 14:00",
    end: "2026-12-09 15:00",
    more: [rule],
  });
  const ben = weekly("RRULE:FREQ=WEEKLY;COUNT=2");
  o.serve("owner.ics", CALL, ben);
  await o.connect(owner, "owner.ics");
  await o.rule(owner, "call", A);
  await o.accept(owner);
  const both = [
    "12-08 09:00 to 12-08 10:00 Call: Ann",
    "12-09 13:00 to 12-09 14:00 Call: Ben",
  ];
  assert.deepEqual(o.entries(owner), both);

  // Ann goes in the calendar, so this page has a deletion to accept. Then the service has a bad day.
  o.serve("owner.ics", ben);
  const opened = await o.open(owner);
  assert.match(opened.line("Call: Ann"), /Deleted/);
  const whole = calendar([ben]);
  const html = { headers: { "content-type": "text/html" } };
  const bad: Record<string, () => OutsideAnswer> = {
    "an error": () => 503,
    "another address with a page to sign in": () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://calendar.example.com/sign-in" },
      }),
    "a page to sign in": () =>
      new Response("<!DOCTYPE html><html><body>Sign in</body></html>", html),
    "the calendar without its events": () =>
      new Response(whole.slice(0, whole.indexOf("BEGIN:VEVENT"))),
    "a file that stops in the last event": () =>
      new Response(whole.slice(0, whole.indexOf("END:VEVENT"))),
    nothing: () => new Response(""),
    "a connection that breaks": () => "broken-body",
    "a closed connection": () => "drop",
  };
  o.feeds["sign-in"] = bad["a page to sign in"]!;
  for (const [name, answer] of Object.entries(bad)) {
    o.feeds["owner.ics"] = answer;
    const page = await o.open(owner);
    assert.match(page.text, /Your calendar cannot be read now\./, name);
    assert.ok(!page.has("Accept this"), `${name}: there is no plan.`);
    await opened.press("Accept this week");
    assert.deepEqual(o.entries(owner), both, name);
  }

  // One event that the add-on cannot read keeps its entry, and the others go on.
  const unreadable = [
    "RRULE:FREQ=HOURLY",
    "RDATE;TZID=America/New_York:20261210T100000",
    "RDATE;TZID=Europe/Belgrade;VALUE=PERIOD:20261210T100000/PT2H",
    "RDATE;VALUE=DATE:20261210",
  ].map(weekly);
  for (const odd of [
    ...unreadable,
    { ...ben, end: "2028-01-01 15:00", more: [] },
  ]) {
    o.serve(
      "owner.ics",
      { ...CALL, start: "2026-12-08 12:00", end: "2026-12-08 13:00" },
      odd,
    );
    assert.match(
      (await o.open(owner)).text,
      /Events that the add-on cannot read .*Call: Ben/,
    );
    await o.accept(owner);
    assert.deepEqual(o.entries(owner), [
      "12-08 11:00 to 12-08 12:00 Call: Ann",
      both[1],
    ]);
  }

  // The same calendar has a new address.
  o.serve(
    "new.ics",
    { ...CALL, start: "2026-12-08 16:00", end: "2026-12-08 17:00" },
    ben,
  );
  assert.equal((await o.connect(owner, "new.ics", "webcal")).status, 200);
  await o.accept(owner);
  const last = [both[1], "12-08 15:00 to 12-08 16:00 Call: Ann"].sort();
  assert.deepEqual(o.entries(owner), last);

  // Another calendar of the person lists the call with Ann too. The one with Ben is only in the first calendar.
  const ann = o.entry(owner, "Call: Ann").id;
  const annOn = (day: string) => ({
    ...CALL,
    start: `2026-12-${day} 16:00`,
    end: `2026-12-${day} 17:00`,
  });
  const finn = event("finn", "Call: Finn", "2026-12-11 10:00", "11:00");
  o.serve("other.ics", annOn("08"), finn);
  await o.connect(owner, "other.ics");
  await o.accept(owner);
  assert.deepEqual(o.entries(owner), [
    ...last,
    "12-11 09:00 to 12-11 10:00 Call: Finn",
  ]);
  // Ann moves while the second calendar is saved. Then the person goes back to the first one, where Ben is gone.
  o.serve("other.ics", annOn("10"), finn);
  await o.accept(owner);
  const moved = "12-10 15:00 to 12-10 16:00 Call: Ann",
    also = "12-11 09:00 to 12-11 10:00 Call: Finn";
  assert.deepEqual(o.entries(owner), [both[1], moved, also]);
  o.serve("new.ics", annOn("10"));
  await o.connect(owner, "new.ics");
  assert.match(
    (await o.open(owner)).line("Call: Ben"),
    /Deleted/,
    "The entries of the first calendar are in the plan again.",
  );
  await o.accept(owner);
  assert.deepEqual(o.entries(owner), [moved, also]);
  // Ann moves in the first calendar, and the person changes once more to the second, which has the old day.
  o.serve("new.ics", annOn("09"));
  await o.accept(owner);
  assert.deepEqual(o.entries(owner), [
    "12-09 15:00 to 12-09 16:00 Call: Ann",
    also,
  ]);
  await o.connect(owner, "other.ics");
  await o.accept(owner);
  assert.deepEqual(o.entries(owner), [moved, also]);
  assert.equal(
    o.entry(owner, "Call: Ann").id,
    ann,
    "It is one entry all the time.",
  );

  // Clear the saved secret.
  const page = await o.open(owner);
  const [clear] =
    page.html.match(/<input\b[^>]*name="[^"]*:clear"[^>]*>/) ?? [];
  const name = attribute(clear ?? "", "name")!;
  assert.equal(
    (
      await o.send(owner, "/actions/connect", {
        [name.replace(":clear", "")]: [""],
        [name]: ["true"],
      })
    ).status,
    200,
  );
  await o.accept(owner);
  assert.deepEqual(o.entries(owner), [moved, also], "The entries stay.");
  assert.doesNotMatch((await o.open(owner)).text, /Call: Finn/);
});

test("A lost answer never leads to two entries, and the add-on knows its own changes afterwards.", async (t) => {
  const o = await office(t, "2026-12-07T08:00:00Z");
  const { owner, A } = o;
  const call = (name: string, day: string): Event => ({
    uid: name,
    title: `Call: ${name}`,
    start: `2026-12-${day} 10:00`,
    end: `2026-12-${day} 11:00`,
  });
  o.serve(
    "owner.ics",
    call("Ann", "08"),
    call("Ben", "09"),
    call("Cleo", "10"),
    call("Dora", "11"),
  );
  await o.connect(owner, "owner.ics");
  await o.rule(owner, "call", A);
  const lost = () => new TypeError("fetch failed");
  // Clockify makes the entry of Ann, and its answer gets lost. The request for Ben never arrives. The one for Cleo
  // arrives when the add-on has given up. Dora has no trouble.
  const later: (() => Promise<unknown>)[] = [];
  o.net.pass = async (request, next) => {
    if (request.method !== "POST") return next(request);
    const { description } = (await request.clone().json()) as Row;
    if (description === "Call: Dora") return next(request);
    if (description === "Call: Ann") await next(request);
    const copy = request.clone();
    if (description === "Call: Cleo") later.push(() => next(copy));
    throw lost();
  };
  await (await o.open(owner)).press("Accept this week");
  o.net.pass = undefined;
  const ann = "12-08 09:00 to 12-08 10:00 Call: Ann",
    ben = "12-09 09:00 to 12-09 10:00 Call: Ben";
  const cleo = "12-10 09:00 to 12-10 10:00 Call: Cleo",
    dora = "12-11 09:00 to 12-11 10:00 Call: Dora";
  assert.deepEqual(o.entries(owner), [ann, dora]);
  await o.accept(owner);
  assert.deepEqual(
    o.entries(owner),
    [ann, dora],
    "It does not make a second one by itself.",
  );
  for (const send of later) await send();
  for (let n = 0; n < 3; n++) await o.accept(owner);
  assert.deepEqual(o.entries(owner), [ann, cleo, dora]);
  // The person looked in Clockify: the call with Ben is not there.
  await (await o.open(owner)).press("Bring in", ["Call: Ben"]);
  await o.accept(owner);
  assert.deepEqual(o.entries(owner), [ann, ben, cleo, dora]);
  const ids = o
    .rows(owner)
    .map(({ id }) => id)
    .sort();

  // All four move by a day. The answer for Ann gets lost, the change of Ben does not arrive. Then Dora goes, and the
  // answer of that deletion gets lost.
  const moved = [call("Ann", "09"), call("Ben", "10"), call("Cleo", "11")];
  const lose = (method: string, stored: (request: Request) => boolean) => {
    o.net.pass = async (request, next) => {
      if (request.method !== method) return next(request);
      const known = o
        .rows(owner)
        .find(({ id }) => request.url.endsWith(String(id)));
      if (["Call: Cleo"].includes(String(known?.description)))
        return next(request);
      if (stored(request)) await next(request);
      throw lost();
    };
  };
  const isBen = (request: Request) =>
    request.url.endsWith(String(o.entry(owner, "Call: Ben").id));
  o.serve("owner.ics", ...moved, call("Dora", "11"));
  lose("PUT", (request) => !isBen(request));
  await (await o.open(owner)).press("Accept this week");
  o.serve("owner.ics", ...moved);
  lose("DELETE", () => true);
  await (await o.open(owner)).press("Accept this week");
  o.net.pass = undefined;
  await o.accept(owner);
  const next = [
    "12-09 09:00 to 12-09 10:00 Call: Ann",
    "12-10 09:00 to 12-10 10:00 Call: Ben",
    "12-11 09:00 to 12-11 10:00 Call: Cleo",
  ];
  assert.deepEqual(o.entries(owner), next);
  assert.doesNotMatch(
    (await o.open(owner)).text,
    /You changed this entry in Clockify/,
  );
  assert.ok(
    o.rows(owner).every(({ id }) => ids.includes(id)),
    "They are the first entries.",
  );
});

test("An entry that Clockify refuses stops no other one: it stays in the plan with the reason until a later accept.", async (t) => {
  const o = await office(t, "2026-12-07T08:00:00Z");
  const { member } = o;
  const shared = String(
    (o.twin.clock.state.projects as unknown as Row[]).find(
      ({ name }) => name === "Public Project",
    )!.id,
  );
  const event = (title: string, day: string): Event => ({
    uid: title,
    title,
    start: `2026-12-${day} 10:00`,
    end: `2026-12-${day} 11:00`,
  });
  const events = [
    event("acme one", "08"),
    event("acme two", "09"),
    event("acme three", "10"),
  ];
  o.serve("member.ics", ...events);
  await o.connect(member, "member.ics");
  await o.rule(member, "acme", shared);
  o.net.pass = async (request, next) =>
    request.method === "POST" &&
    ((await request.clone().json()) as Row).description === "acme two"
      ? Response.json(
          { message: "Can't edit locked time entry.", code: 1003 },
          { status: 403 },
        )
      : next(request);
  await (await o.open(member)).press("Accept this week (3 changes)");
  const one = "12-08 09:00 to 12-08 10:00 acme one",
    three = "12-10 09:00 to 12-10 10:00 acme three";
  assert.deepEqual(o.entries(member), [one, three]);
  assert.match((await o.open(member)).line("acme two"), /Last time: \S+/);
  o.net.pass = undefined;
  await o.accept(member);
  const two = "12-09 09:00 to 12-09 10:00 acme two";
  assert.deepEqual(o.entries(member), [one, two, three]);
  assert.doesNotMatch((await o.open(member)).text, /Last time:/);

  // The workspace asks for a task from now on, and the rule has none.
  o.twin.clock.configure({
    settings: { forceTasks: true, forceProjects: true },
  } as never);
  o.serve("member.ics", ...events, event("acme four", "11"));
  const page = await o.open(member);
  assert.match(
    page.line("acme four"),
    /Not written\. This workspace requires a task\. Add the rule acme again with it\./,
  );
  await o.accept(member);
  assert.deepEqual(o.entries(member), [one, two, three]);
  const task = (o.twin.clock.state.tasks as unknown as Row[]).find(
    ({ projectId }) => projectId === shared,
  )!;
  await o.rule(member, "acme", shared, { task: [task.name] });
  await o.accept(member);
  assert.equal(o.entry(member, "acme four").taskId, task.id);
});
