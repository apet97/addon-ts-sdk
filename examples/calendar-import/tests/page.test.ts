import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchCalendar } from "../src/lib/events.js";
import { ADDRESS, event, file, open } from "./calendar.js";

const CALL = event("a@x", "Acme call", "20261207T090000", "20261207T100000");
const PAGE = "/components/calendar";
type World = Awaited<ReturnType<typeof open>>;
const notes = async (world: World, query?: string) =>
  (await world.page(query)).lines.map(({ day, note }) => `${day} ${note}`);
const other = ({ twin }: World) =>
  (twin.clock.state.users as unknown as { id: string; name: string }[]).find(
    ({ name }) => name === "Other User",
  )!.id;
/** Change the own settings of the installing user. */
function prefer({ twin }: World, change: object) {
  const me = twin.clock.state.users.find(
    ({ id }) => id === twin.clock.userId,
  ) as unknown as { settings: object };
  Object.assign(me.settings, change);
}
/** Change the profile of the installing user, and let the hourly job read it. */
async function profile({ twin }: World, change: object) {
  const id = twin.clock.userId;
  const saved = twin.clock.state.memberProfiles as unknown as object[];
  saved.push({ id, ...change });
  await twin.runSchedules();
}

test("one button accepts a day or a week, and writes only what the person saw", async (t) => {
  const friday = event(
    "b@x",
    "Acme demo",
    "20261211T090000",
    "20261211T100000",
  );
  const world = await open(t, { calendar: [CALL, friday] });
  assert.match((await world.page()).text, /Accept this week \(2 changes\)/);
  assert.equal(await world.accept("2026-12-11", "day"), "Entries: 1 created.");
  assert.deepEqual(world.times(), ["2026-12-11T09:00 10:00 Acme demo"]);

  const changed =
    "The calendar or Clockify changed since you opened this plan. Nothing was written. Check the new plan and accept it.";
  const accept = (plan: string) =>
    world.press("accept", { day: "2026-12-09", span: "week", plan });
  const before = await world.page();
  world.events = [
    event("a@x", "Acme call", "20261207T093000", "20261207T100000"),
    friday,
  ];
  assert.equal(await accept(before.digest), changed);
  const again = await world.page();
  await world.edit({ description: "Acme demo for Ann" });
  assert.equal(await accept(again.digest), changed);
  assert.equal(world.entries().length, 1);
  assert.equal(await world.accept(), "Entries: 1 created.");
});

test("two accepts at one time create one entry", async (t) => {
  const world = await open(t, { calendar: [CALL] });
  const { digest: plan } = await world.page();
  const body = { day: "2026-12-09", span: "week", plan };
  await Promise.all([world.press("accept", body), world.press("accept", body)]);
  assert.equal(world.entries().length, 1);
  assert.deepEqual(await notes(world), ["2026-12-07 In step."]);
});

test("an edit in Clockify wins, and the page says so", async (t) => {
  const world = await open(t, { calendar: [CALL] });
  await world.accept();
  await world.edit({ end: "2026-12-07T09:45:00Z" });
  assert.deepEqual(await notes(world), [
    "2026-12-07 You changed this entry in Clockify, so it stays as it is.",
  ]);
  world.events = [
    event("a@x", "Acme call", "20261209T090000", "20261209T100000"),
  ];
  assert.deepEqual(await notes(world), [
    "2026-12-07 The calendar does not have the event on this day. You changed the entry in Clockify, so it stays.",
    "2026-12-09 You changed the entry of this event in Clockify, and it stays on 2026-12-07. There is no second one.",
  ]);
  world.events = [];
  await world.accept();
  assert.deepEqual(world.times(), ["2026-12-07T09:00 09:45 Acme call"]);
});

test("an entry that the person moved out of the week or deleted gets no second one", async (t) => {
  const world = await open(t, { calendar: [CALL] });
  await world.accept();
  await world.edit({
    start: "2026-12-21T09:00:00Z",
    end: "2026-12-21T10:00:00Z",
  });
  assert.match((await notes(world))[0] ?? "", /^2026-12-07 You changed/);
  const [{ id } = { id: "" }] = world.entries();
  await world.twin.user("DELETE", `/time-entries/${id}`);
  assert.deepEqual(await notes(world), [
    "2026-12-07 You deleted its entry in Clockify, so it gets no new one.",
  ]);
  await world.accept();
  assert.deepEqual(world.times(), []);
});

for (const [what, fail, reason] of [
  [
    "refuses a write",
    () => Response.json({ code: 4030, message: "Locked." }, { status: 403 }),
    "Clockify refused it: Locked.",
  ],
  [
    "gets too many requests",
    () =>
      Response.json(
        { code: 429, message: "Too many requests" },
        { status: 429 },
      ),
    "Clockify received too many requests. Accept again in one minute.",
  ],
  [
    "cannot be reached",
    () => {
      const cause = Object.assign(new Error("refused"), {
        code: "ECONNREFUSED",
      });
      throw new TypeError("fetch failed", { cause });
    },
    "The add-on could not reach Clockify. Accept again.",
  ],
  [
    "does not say what it did",
    () => new Response("Bad gateway", { status: 502 }),
    "Clockify did not say whether it did this. The plan shows what Clockify has now.",
  ],
] as const)
  test(`when Clockify ${what}, the line says so and the others are written`, async (t) => {
    let failing = false;
    const world = await open(t, {
      calendar: [CALL],
      transport: async (request, next) =>
        failing && request.method === "PUT" ? fail() : next(request),
    });
    await world.accept();
    world.events = [
      event("a@x", "Acme call", "20261208T090000", "20261208T100000"),
      event("b@x", "Acme demo", "20261211T090000", "20261211T100000"),
    ];
    failing = true;
    assert.equal(
      await world.accept(),
      "Entries: 1 created. Not written: 1. The plan says why.",
    );
    assert.deepEqual(await notes(world), [
      `2026-12-08 The entry moves from 2026-12-07 to 2026-12-08. Last time: ${reason}`,
      "2026-12-11 In step.",
    ]);
    failing = false;
    assert.equal(await world.accept(), "Entries: 1 changed.");
    assert.equal(world.entries().length, 2);
  });

test("an entry that changes right before the write stays as the person left it", async (t) => {
  let before: (() => Promise<void>) | undefined;
  const world = await open(t, {
    calendar: [CALL],
    async transport(request, next) {
      const work = before;
      if (work && /\/time-entries\/\w+$/.test(request.url)) {
        before = undefined;
        await work();
      }
      return next(request);
    },
  });
  await world.accept();
  world.events = [
    event("a@x", "Acme talk", "20261207T090000", "20261207T100000"),
  ];
  const { digest: plan } = await world.page();
  before = () => world.edit({ description: "Acme call, with Ann" });
  assert.equal(
    await world.press("accept", { day: "2026-12-09", span: "week", plan }),
    "Entries: none written. Not written: 1. The plan says why.",
  );
  assert.deepEqual(world.times(), [
    "2026-12-07T09:00 10:00 Acme call, with Ann",
  ]);
  assert.deepEqual(await notes(world), [
    "2026-12-07 You changed this entry in Clockify, so it stays as it is.",
  ]);
});

test("one day of a long event comes back alone", async (t) => {
  const world = await open(t, {
    calendar: [event("f@x", "Acme fair", "20261207", "20261211")],
  });
  await world.press("choose", (await world.page()).lines[0]?.button);
  await world.accept();
  await world.edit({ description: "Acme fair, stand 4" });
  for (const { id } of world.entries().slice(1))
    await world.twin.user("DELETE", `/time-entries/${id}`);
  const { lines } = await world.page();
  assert.deepEqual(
    lines.map(({ day, button }) => `${day} ${button?.choice}`),
    ["2026-12-07 in", "2026-12-08 undefined", "2026-12-09 in", "2026-12-10 in"],
  );
  await world.press("choose", lines[2]?.button);
  assert.equal(await world.accept(), "Entries: 1 created.");
  // The same button of a page that is still open in another tab: the day has its entry now.
  assert.equal(
    await world.press("choose", lines[2]?.button),
    "Nothing changed.",
  );
  await world.accept();
  assert.deepEqual(world.times(), [
    "2026-12-08T09:00 17:00 Acme fair, stand 4",
    "2026-12-09T09:00 17:00 Acme fair",
  ]);
});

test("an equal entry of the person gets no second one and is never changed", async (t) => {
  const world = await open(t, { calendar: [CALL] });
  await world.twin.user("POST", "/time-entries", {
    start: "2026-12-07T09:00:00Z",
    end: "2026-12-07T10:00:00Z",
    description: "Acme call",
    projectId: world.project,
  });
  assert.deepEqual(await notes(world), [
    "2026-12-07 You have an equal entry already, so there is no second one.",
  ]);
  world.events = [];
  await world.accept();
  assert.equal(world.entries().length, 1);
});

test("only a finished and equal entry of the person itself counts as there", async (t) => {
  // New York is five hours behind UTC, so the week is from 05:00 UTC on Monday to 05:00 UTC on Monday.
  const zone = "America/New_York";
  const at = (uid: string, start: string, end: string) =>
    event(uid, `Acme ${uid}`, start, end);
  const world = await open(t, {
    now: "2026-12-14T03:00:00Z",
    timeZone: zone,
    calendar: [
      at("first", "20261207T000000", "20261207T003000"),
      at("timer", "20261208T090000", "20261208T100000"),
      at("theirs", "20261209T090000", "20261209T100000"),
      at("last", "20261213T233000", "20261213T235000"),
      at("next", "20261214T000000", "20261214T003000"),
    ],
  });
  const save = async (
    name: string,
    start: string,
    end?: string,
    user = world.twin.clock.userId,
  ) => {
    const { status, body } = await world.twin.user(
      "POST",
      `/user/${user}/time-entries`,
      { start, end, description: `Acme ${name}`, projectId: world.project },
    );
    assert.equal(status, 201, JSON.stringify(body));
  };
  await save(
    "theirs",
    "2026-12-09T14:00:00Z",
    "2026-12-09T15:00:00Z",
    other(world),
  );
  await save("first", "2026-12-07T05:00:00Z", "2026-12-07T05:30:00Z");
  await save("last", "2026-12-14T04:30:00Z", "2026-12-14T04:50:00Z");
  await save("next", "2026-12-14T05:00:00Z", "2026-12-14T05:30:00Z");
  await save("timer", "2026-12-08T14:00:00Z");
  const there = "You have an equal entry already, so there is no second one.";
  // Without a day, the page shows the week of today. In New York it is still Sunday.
  assert.deepEqual(await notes(world, ""), [
    `2026-12-07 ${there}`,
    "2026-12-08 New entry.",
    "2026-12-09 New entry.",
    `2026-12-13 ${there}`,
  ]);
  assert.match(
    (await world.page("")).html,
    /name="day"[^>]*value="2026-12-13"/,
  );
  assert.deepEqual(await notes(world, "day=2026-12-14&span=day"), [
    `2026-12-14 ${there}`,
  ]);
  assert.match((await world.page()).text, /Times are in America\/New_York/);
});

test("an all-day event becomes a normal working day of the person", async (t) => {
  const world = await open(t, {
    calendar: [event("f@x", "Acme fair", "20261211", "20261215")],
  });
  assert.deepEqual(await notes(world), [
    "2026-12-11 New entry.",
    "2026-12-12 You do not work on this day, so it gets no entry.",
    "2026-12-13 You do not work on this day, so it gets no entry.",
  ]);
  await world.accept();
  assert.deepEqual(world.times(), ["2026-12-11T09:00 17:00 Acme fair"]);

  await profile(world, {
    workCapacity: "PT6H",
    workingDays: ["SATURDAY", "SUNDAY"],
  });
  prefer(world, { myStartOfDay: "07:30" });
  world.events = [
    event("g@x", "Acme fair", "20261211", "20261213"),
    // More than 24 hours in a row are whole days too.
    event("h@x", "Acme camp", "20261212T200000", "20261214T080000"),
  ];
  await world.accept();
  assert.deepEqual(world.times(), [
    "2026-12-12T07:30 13:30 Acme camp",
    "2026-12-12T07:30 13:30 Acme fair",
    "2026-12-13T07:30 13:30 Acme camp",
  ]);
});

test("a profile without hours takes those of the workspace", async (t) => {
  const world = await open(t, {
    calendar: [event("f@x", "Acme fair", "20261211", "20261213")],
    settings: { workCapacity: "PT7H30M" },
  } as object);
  await profile(world, { workCapacity: null, workingDays: null });
  await world.accept();
  // Friday is a working day, and Saturday is none.
  assert.deepEqual(world.times(), ["2026-12-11T09:00 16:30 Acme fair"]);
});

test("days, times and an event over midnight follow the time zone of the person", async (t) => {
  const world = await open(t, {
    timeZone: "America/New_York",
    calendar: [
      // 04:30 UTC on Monday is 23:30 on Sunday in New York.
      event("u@x", "Acme late", "20261207T043000Z", "20261207T053000Z"),
      event("n@x", "Acme night", "20261211T220000", "20261212T020000"),
      event("z@x", "Acme note", "20261210T090000", "20261210T090000"),
      event("f@x", "Acme day", "20261210", "20261211"),
    ],
  });
  assert.deepEqual(await notes(world), [
    "2026-12-10 It has no length, so it gets no entry.",
    "2026-12-10 New entry.",
    "2026-12-11 New entry.",
  ]);
  await world.accept();
  await world.accept("2026-12-06", "day");
  assert.deepEqual(world.times(), [
    "2026-12-07T04:30 05:30 Acme late",
    "2026-12-10T14:00 22:00 Acme day",
    "2026-12-12T03:00 07:00 Acme night",
  ]);
});

test("a week starts on the day in the profile of the person", async (t) => {
  const world = await open(t, {
    calendar: [
      event("s@x", "Acme demo", "20261206T090000", "20261206T100000"),
      event("e@x", "Acme talk", "20261213T090000", "20261213T100000"),
    ],
  });
  prefer(world, { weekStart: "SUNDAY" });
  assert.deepEqual(await notes(world), ["2026-12-06 New entry."]);
  await world.accept();
  assert.deepEqual(world.times(), ["2026-12-06T09:00 10:00 Acme demo"]);
});

test("the longest keyword wins, and an event without a rule stays out", async (t) => {
  const world = await open(t, {
    calendar: [
      event("a@x", "ACME: design review", "20261207T090000", "20261207T100000"),
      event("b@x", "Acmeville trip", "20261208T090000", "20261208T100000"),
    ],
  });
  const tag = world.twin.clock.state.tags[0] as unknown as { id: string };
  const joined = (
    world.twin.clock.state.projects as unknown as { id: string; name: string }[]
  ).find(({ name }) => name === "Joined Project")!;
  Object.assign(joined, { billable: true });
  await world.press("addRule", {
    keyword: "Design review",
    project: joined.id,
    task: "Joined Task",
    tags: [tag.id],
  });
  assert.deepEqual(await notes(world), [
    "2026-12-07 New entry.",
    "2026-12-08 No rule matches, so it stays out of Clockify.",
  ]);
  await world.accept();
  const [entry] = world.entries();
  assert.equal(entry?.projectId, joined.id);
  assert.ok(entry.taskId);
  assert.deepEqual(entry.tagIds, [tag.id]);
  assert.equal(entry.billable, true);
  // A new title without a rule keeps the project, the task and the tags.
  world.events = [event("a@x", "Lunch", "20261207T090000", "20261207T100000")];
  await world.accept();
  assert.equal(world.entries()[0]?.description, "Lunch");
  assert.equal(world.entries()[0]?.projectId, joined.id);
  assert.equal(world.entries()[0]?.taskId, entry.taskId);
  assert.deepEqual(world.entries()[0]?.tagIds, [tag.id]);
  // A rule for the same project without a task takes the task off.
  await world.press("addRule", { keyword: "dinner", project: joined.id });
  world.events = [event("a@x", "Dinner", "20261207T090000", "20261207T100000")];
  await world.accept();
  assert.equal(world.entries()[0]?.projectId, joined.id);
  assert.equal(world.entries()[0]?.taskId, null);
  world.events = [event("a@x", "Lunch", "20261207T090000", "20261207T100000")];
  await world.accept();
  // Another rule changes the entry.
  await world.press("addRule", { keyword: "lunch", project: world.project });
  await world.accept();
  assert.equal(world.entries()[0]?.projectId, world.project);
  assert.equal(world.entries()[0]?.taskId, null);
  assert.deepEqual(world.entries()[0]?.tagIds, []);
  assert.equal(world.entries()[0]?.billable, false);
});

test("of two keywords with one length the first in the alphabet wins, and a title has 3,000 characters at most", async (t) => {
  const title = `Acme call ${"x".repeat(3000)}`;
  const world = await open(t, {
    calendar: [event("a@x", title, "20261207T090000", "20261207T100000")],
  });
  const { projects } = world.twin.clock.state as unknown as {
    projects: { id: string; name: string }[];
  };
  const { id } = projects.find(({ name }) => name === "Joined Project")!;
  await world.press("addRule", { keyword: "call", project: id });
  await world.accept();
  const [entry] = world.entries();
  assert.equal(entry?.projectId, world.project);
  assert.equal(entry.description, title.slice(0, 3000));
  assert.deepEqual(await notes(world), ["2026-12-07 In step."]);
});

test("an event without a rule stays out, also when one of its days was left out", async (t) => {
  const trip = (title: string) => event("f@x", title, "20261208", "20261210");
  const world = await open(t, { calendar: [trip("Acme trip")] });
  await world.press("choose", (await world.page()).lines[0]?.button);
  world.events = [trip("Doctor")];
  assert.deepEqual(await notes(world), [
    "2026-12-08 You left it out.",
    "2026-12-09 No rule matches, so it stays out of Clockify.",
  ]);
  await world.accept();
  assert.deepEqual(world.entries(), []);
});

test("without a rule each day of an event keeps its own project", async (t) => {
  const fair = (title: string, until: string) =>
    event("f@x", title, "20261208", until);
  const world = await open(t, { calendar: [fair("Acme fair", "20261210")] });
  await world.accept();
  await world.edit({ projectId: undefined });
  // It also gets one more day.
  world.events = [fair("Fair", "20261211")];
  await world.accept();
  assert.deepEqual(
    world
      .entries()
      .map(({ description, projectId }) => [description, projectId]),
    [
      ["Acme fair", null],
      ["Fair", world.project],
      ["Fair", world.project],
    ],
  );
});

test("a rule with an archived project or tag asks for another one", async (t) => {
  const world = await open(t, { calendar: [CALL] });
  const { state } = world.twin.clock;
  const project = state.projects.find(({ id }) => id === world.project)!;
  Object.assign(project, { archived: true });
  const another = [
    "2026-12-07 Not written. The project or a tag of the rule acme is archived or gone. Add the rule again with another one.",
  ];
  assert.deepEqual(await notes(world), another);
  await world.accept();
  assert.deepEqual(world.times(), []);
  // The project is back, and a tag of the rule goes.
  Object.assign(project, { archived: false });
  const tag = state.tags[0] as unknown as { id: string };
  await world.press("addRule", {
    keyword: "Acme",
    project: world.project,
    tags: [tag.id],
  });
  assert.deepEqual(await notes(world), ["2026-12-07 New entry."]);
  Object.assign(tag, { archived: true });
  assert.deepEqual(await notes(world), another);
});

test("a calendar that cannot be read as a whole never looks empty", async (t) => {
  const world = await open(t, { calendar: [CALL] });
  await world.accept();
  const whole = file(CALL);
  const bad: [ReturnType<World["answer"]>, RegExp][] = [
    [new Response("<html>Sign in</html>"), /is not a calendar, such as a/],
    [new Response(whole.slice(0, -30)), /arrived only in part/],
    [new Response(""), /is not a calendar/],
    [404, /answered with status 404/],
    ["broken-body", /did not give a whole answer in time/],
  ];
  const { digest: plan } = await world.page();
  for (const [answer, message] of bad) {
    world.answer = () => (answer instanceof Response ? answer.clone() : answer);
    const { text, digest } = await world.page();
    assert.match(text, message);
    assert.match(text, /There is no plan, and no entry changes/);
    assert.equal(digest, "");
    const body = { day: "2026-12-09", span: "week", plan: plan || "none" };
    assert.match(await world.press("accept", body), /^Nothing was written\. /);
    const refused = await world.twin.call("/actions/connect", {
      method: "POST",
      body: { address: ADDRESS },
    });
    assert.equal(refused.status, 400);
    assert.match(JSON.stringify(refused.body), message);
  }
  assert.equal(world.entries().length, 1);
});

test("a calendar service that is slow gets ten seconds", async (t) => {
  const over = AbortSignal.abort(new DOMException("Too slow", "TimeoutError"));
  const { mock } = t.mock.method(AbortSignal, "timeout", () => over);
  const outside = {
    calendar: {
      variables: {},
      problem: () => undefined,
      fetch: (_: string, init?: RequestInit) =>
        init?.signal === over
          ? Promise.reject(over.reason as Error)
          : Promise.resolve(new Response(file(CALL))),
    },
  };
  await assert.rejects(
    fetchCalendar({ outside }, ADDRESS, "UTC"),
    /did not give a whole answer in time/,
  );
  assert.deepEqual(
    mock.calls.map(({ arguments: [limit] }) => limit),
    [10_000],
  );
});

test("an all-day event waits until the working day is read", async (t) => {
  let deny = true;
  const world = await open(t, {
    calendar: [CALL, event("f@x", "Acme fair", "20261211", "20261212")],
    transport: (request, next) =>
      deny && request.url.includes("/member-profile/")
        ? Promise.resolve(new Response(null, { status: 404 }))
        : next(request),
  });
  assert.deepEqual(await notes(world), [
    "2026-12-07 New entry.",
    "2026-12-11 The add-on reads your working day now. Open the page again in a minute.",
  ]);
  await world.accept();
  assert.equal(world.entries().length, 1);
  deny = false;
  await world.twin.runSchedules();
  await world.accept();
  assert.equal(world.entries().length, 2);
});

test("an event that cannot be read is named, and its entry stays", async (t) => {
  const world = await open(t, { calendar: [CALL] });
  await world.accept();
  world.events = [
    CALL.replace("END:VEVENT", "RRULE:FREQ=HOURLY\r\nEND:VEVENT"),
  ];
  const { text, lines } = await world.page();
  assert.match(text, /Acme call: It repeats hourly, which is not read\./);
  assert.deepEqual(lines, []);
  await world.accept();
  assert.equal(world.entries().length, 1);
});

test("people.viewers: a person sees only their own calendar, also as an admin", async (t) => {
  const world = await open(t, { calendar: [] });
  const { twin } = world;
  const member = other(world);
  twin.outside.answer = ({ path }) =>
    new Response(path.startsWith("/theirs") ? file(CALL) : file());
  const address = "https://calendar.example.com/theirs.ics";
  await world.press("connect", { address }, member);
  await world.press(
    "addRule",
    { keyword: "call", project: world.project },
    member,
  );
  const theirs = await world.page(undefined, member);
  assert.equal(theirs.lines.length, 1);
  await world.accept("2026-12-09", "week", member);
  assert.equal(world.entries()[0]?.userId, member);
  const mine = await world.page();
  assert.deepEqual(mine.lines, []);
  assert.doesNotMatch(mine.html, /Acme call|theirs\.ics/);
  assert.doesNotMatch(theirs.html, /theirs\.ics/);
  assert.equal(twin.outside.calls.at(-1)?.path, "/private-token/basic.ics");
  // The database holds neither the address nor a title.
  for (const table of [
    "calendar_pieces",
    "calendar_rules",
    "clockify_addon_data",
  ])
    assert.doesNotMatch(
      JSON.stringify(
        await twin.db?.run({ sql: `SELECT * FROM ${table}`, params: [] }),
      ),
      /Acme call|theirs\.ics/,
    );
});

test("another calendar leaves the entries of the first one", async (t) => {
  const world = await open(t, { calendar: [CALL] });
  await world.accept();
  world.events = [
    event("n@y", "Acme new", "20261208T090000", "20261208T100000"),
  ];
  await world.press("connect", {
    address: "webcal://calendar.example.com/new.ics",
  });
  assert.deepEqual(await notes(world), ["2026-12-08 New entry."]);
  assert.equal(world.twin.outside.calls.at(-1)?.path, "/new.ics");
  // A new address of the same calendar keeps the events in step.
  await world.accept();
  await world.press("connect", {
    address: "https://calendar.example.com/new-address.ics",
  });
  assert.deepEqual(await notes(world), ["2026-12-08 In step."]);
  await world.press("connect", { "address:clear": true });
  assert.match((await world.page()).text, /Connect your calendar first/);
  assert.equal(world.entries().length, 2);
  // The hourly job reads nobody without a calendar.
  assert.deepEqual(
    await world.twin.db?.run({
      sql: "SELECT user_id FROM calendar_people",
      params: [],
    }),
    [],
  );
});

test("an event of another calendar that equals an entry gets no second one", async (t) => {
  const world = await open(t, { calendar: [CALL] });
  await world.accept();
  // The person moved to another calendar program, which gave each event a new ID.
  world.events = [CALL.replace("UID:a@x", "UID:b@y")];
  await world.press("connect", {
    address: "https://calendar.example.com/other.ics",
  });
  assert.deepEqual(await notes(world), [
    "2026-12-07 You have an equal entry already, so there is no second one.",
  ]);
  await world.accept();
  assert.equal(world.entries().length, 1);
});

test("a calendar that comes back has its entries again", async (t) => {
  const review = event(
    "r@x",
    "Acme review",
    "20261208T090000",
    "20261208T100000",
  );
  const world = await open(t, { calendar: [CALL, review] });
  await world.accept();
  const other = { address: "https://calendar.example.com/other.ics" };
  // An address without events, and another calendar: nothing is deleted.
  world.events = [];
  await world.press("connect", other);
  assert.deepEqual(await notes(world), []);
  world.events = [
    event("n@y", "Acme new", "20261210T090000", "20261210T100000"),
  ];
  await world.accept();
  assert.equal(world.entries().length, 3);
  // The first calendar is back. One event moved, and one was deleted.
  world.events = [
    event("a@x", "Acme call", "20261209T090000", "20261209T100000"),
  ];
  await world.press("connect", { address: ADDRESS });
  assert.equal(await world.accept(), "Entries: 1 changed, 1 deleted.");
  assert.deepEqual(world.times(), [
    "2026-12-09T09:00 10:00 Acme call",
    "2026-12-10T09:00 10:00 Acme new",
  ]);
});

test("the same calendar at a new address goes on, also when it was empty at first", async (t) => {
  const world = await open(t, { calendar: [CALL] });
  await world.accept();
  world.events = [];
  await world.press("connect", {
    address: "https://calendar.example.com/new-address.ics",
  });
  world.events = [
    event("a@x", "Acme call", "20261209T090000", "20261209T100000"),
  ];
  assert.equal(await world.accept(), "Entries: 1 changed.");
  world.events = [];
  assert.equal(await world.accept(), "Entries: 1 deleted.");
  assert.deepEqual(world.times(), []);
});

test("words of a calendar and of a rule never become markup", async (t) => {
  const world = await open(t, {
    calendar: [
      event("<b>@x", "Acme <img src=x>", "20261207T090000", "20261207T100000"),
    ],
  });
  const { html, lines } = await world.page();
  assert.doesNotMatch(html, /<img|<b>@x/);
  assert.equal(lines[0]?.title, "Acme <img src=x>");
  await world.accept();
  assert.equal(world.entries()[0]?.description, "Acme <img src=x>");
});

test("the forms refuse what the add-on cannot use", async (t) => {
  const world = await open(t);
  const refusal = async (path: string, body: object) => {
    const answer = await world.twin.call(`/actions/${path}`, {
      method: "POST",
      body: { ...body },
    });
    assert.ok(answer.status >= 400 && answer.status < 500);
    return JSON.stringify(answer.body);
  };
  const { project } = world;
  assert.match(
    await refusal("connect", { address: "http://10.0.0.1/" }),
    /https/,
  );
  assert.match(
    await refusal("addRule", { keyword: "?!", project }),
    /one or more words/,
  );
  assert.match(
    await refusal("addRule", { keyword: "x", project: "no" }),
    /listed projects/,
  );
  assert.match(
    await refusal("addRule", { keyword: "x", project, tags: ["no"] }),
    /listed tags/,
  );
  assert.match(
    await refusal("addRule", { keyword: "x", project, task: "Nope" }),
    /open tasks of this project: Public Task/,
  );
  assert.match(
    await refusal("removeRule", { keyword: "nope" }),
    /no such rule/,
  );
  assert.match(
    await refusal("choose", { event: "x", day: "2026-12-07", choice: "out" }),
    /use its buttons/,
  );
  assert.match(
    await refusal("accept", { day: "2026-12-07", span: "year", plan: "x" }),
    /a day or a week/,
  );
  assert.equal(
    await world.press("removeRule", { keyword: "acme" }),
    "Removed the rule acme.",
  );
  assert.match((await world.page()).text, /No rules yet/);
  assert.equal((await world.twin.anonymous(PAGE)).status, 401);
});

test("a person can have 200 rules", async (t) => {
  const world = await open(t);
  const { db, clock } = world.twin;
  for (let index = 1; index < 200; index++)
    await db?.run({
      sql: "INSERT INTO calendar_rules (workspace_id, user_id, keyword, project_id, tag_ids) VALUES (?, ?, ?, ?, '[]')",
      params: [clock.workspaceId, clock.userId, `rule ${index}`, world.project],
    });
  const add = (keyword: string) =>
    world.twin.call("/actions/addRule", {
      method: "POST",
      body: { keyword, project: world.project },
    });
  const { status, body } = await add("one more");
  assert.equal(status, 400);
  assert.match(JSON.stringify(body), /You have 200 rules\. Remove one first\./);
  // A rule that is there can still change.
  assert.equal((await add("rule 7")).status, 200);
});

test("without a calendar an accept writes nothing", async (t) => {
  const world = await open(t, { calendar: [CALL] });
  const { digest: plan } = await world.page();
  await world.press("connect", { "address:clear": true });
  assert.equal(
    await world.press("accept", { day: "2026-12-09", span: "week", plan }),
    "Nothing was written. Connect your calendar.",
  );
  assert.deepEqual(world.entries(), []);
});

test("the list of entries is read to its end", async (t) => {
  const world = await open(t, { calendar: [CALL] });
  const { entries } = world.twin.clock.state as unknown as {
    entries: object[];
  };
  const [first] = structuredClone(entries);
  for (let index = 0; index < 450; index++)
    entries.push({
      ...first,
      id: (0xf0000 + index).toString(16).padStart(24, "0"),
      userId: world.twin.clock.userId,
      description: index < 449 ? `Entry ${index}` : "Acme call",
      projectId: world.project,
      timeInterval: {
        start: "2026-12-07T09:00:00Z",
        end: "2026-12-07T10:00:00Z",
        duration: "PT1H",
      },
    });
  assert.deepEqual(await notes(world), [
    "2026-12-07 You have an equal entry already, so there is no second one.",
  ]);
});

test("the removal of the add-on deletes every row and address", async (t) => {
  const world = await open(t, { calendar: [CALL] });
  await world.accept();
  const { twin } = world;
  const count = async () => {
    const counts = await Promise.all(
      ["calendar_rules", "calendar_pieces", "calendar_people"].map((table) =>
        twin.db?.run({ sql: `SELECT * FROM ${table}`, params: [] }),
      ),
    );
    return counts.map((rows) => rows?.length);
  };
  assert.deepEqual(await count(), [1, 1, 1]);
  assert.ok((await twin.clock.sendLifecycle("DELETED")).ok);
  assert.deepEqual(await count(), [0, 0, 0]);
  assert.equal(world.entries().length, 1);
});

test("a day that is no working day any more loses its entry with the true reason, and no other day gets it", async (t) => {
  const why = "The event is still there, but you do not work on this day now.";
  const world = await open(t, {
    calendar: [event("f@x", "Acme fair", "20261211", "20261215")],
  });
  await world.accept("2026-12-11");
  assert.deepEqual(world.times(), ["2026-12-11T09:00 17:00 Acme fair"]);
  await profile(world, {
    workCapacity: "PT8H",
    workingDays: ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY"],
  });
  assert.deepEqual(await notes(world), [
    `2026-12-11 ${why} The entry is deleted.`,
    "2026-12-12 You do not work on this day, so it gets no entry.",
    "2026-12-13 You do not work on this day, so it gets no entry.",
  ]);
  // The entry of Monday is a new one, and not that of Friday.
  assert.deepEqual(await notes(world, "day=2026-12-14&span=day"), [
    "2026-12-14 New entry.",
  ]);
  await world.edit({ description: "Fair with Ann" });
  assert.equal(
    (await notes(world))[0],
    `2026-12-11 ${why} You changed the entry in Clockify, so it stays.`,
  );
  assert.match((await world.page()).text, /There is nothing to accept/);
  assert.deepEqual(world.times(), ["2026-12-11T09:00 17:00 Fair with Ann"]);
});

test("an event that has no length any more loses its entry with the true reason", async (t) => {
  const world = await open(t, { calendar: [CALL] });
  await world.accept();
  world.events = [
    event("a@x", "Acme call", "20261207T090000", "20261207T090000"),
  ];
  assert.deepEqual(await notes(world), [
    "2026-12-07 The event has no length now. The entry is deleted.",
  ]);
  await world.accept();
  assert.deepEqual(world.times(), []);
});

test("an event that equals an entry of the person gets no entry later either, until the person brings it in", async (t) => {
  const mine = async (world: Awaited<ReturnType<typeof open>>) => {
    const { status, body } = await world.twin.user("POST", "/time-entries", {
      start: "2026-12-07T09:00:00Z",
      end: "2026-12-07T10:00:00Z",
      description: "Acme call",
      projectId: world.project,
    });
    assert.equal(status, 201, JSON.stringify(body));
  };
  const equal = "You have an equal entry already, so there is no second one.";
  const own =
    "You had an entry of your own for this event, so it gets no second one.";
  const twice = CALL.replace("UID:a@x", "UID:b@x");

  // The event moves.
  const world = await open(t, { calendar: [CALL, twice] });
  await mine(world);
  const first = [`2026-12-07 ${equal}`, "2026-12-07 New entry."];
  assert.deepEqual(await notes(world), first);
  assert.deepEqual(await notes(world), first);
  world.events = [
    event("a@x", "Acme call", "20261209T090000", "20261209T100000"),
  ];
  assert.deepEqual(await notes(world), [`2026-12-09 ${own}`]);
  assert.match((await world.page()).text, /There is nothing to accept/);
  const [line] = (await world.page()).lines;
  await world.press("choose", line?.button);
  assert.deepEqual(await notes(world), ["2026-12-09 New entry."]);
  await world.accept();
  assert.deepEqual(world.times(), [
    "2026-12-07T09:00 10:00 Acme call",
    "2026-12-09T09:00 10:00 Acme call",
  ]);

  // The person corrects the entry.
  const other = await open(t, { calendar: [CALL] });
  await mine(other);
  assert.deepEqual(await notes(other), [`2026-12-07 ${equal}`]);
  await other.edit({ end: "2026-12-07T09:45:00Z" });
  assert.deepEqual(await notes(other), [`2026-12-07 ${own}`]);
});

test("the plan names the task of each entry", async (t) => {
  const world = await open(t, { calendar: [CALL] });
  const tasks = world.twin.clock.state.tasks as unknown as {
    id: string;
    name: string;
    projectId: string;
  }[];
  const task = tasks.find(({ projectId }) => projectId === world.project);
  assert.ok(task);
  const rule = { keyword: "Acme", project: world.project };
  await world.press("addRule", { ...rule, task: task.name });
  const cells = async () => {
    const [{ now, after } = { now: "", after: "" }] = (await world.page())
      .lines;
    return [now, after];
  };
  const plain = "2026-12-07 09:00–10:00 · Acme call · Public Project";
  assert.deepEqual(await cells(), ["", `${plain} · Task: ${task.name}`]);
  await world.accept();
  await world.press("addRule", rule);
  assert.deepEqual(await cells(), [
    `${plain} · Task: one that is in none of your rules`,
    plain,
  ]);
});
