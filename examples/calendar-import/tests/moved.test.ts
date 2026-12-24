import assert from "node:assert/strict";
import { test } from "node:test";
import { event, open } from "./calendar.js";

const WEEKDAYS = "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR";
const NEXT_WEEK = "day=2026-12-16&span=week";
const mondays = (day: string, from: string, to: string, ...more: string[]) =>
  event(
    "s@x",
    "Acme review",
    `${day}T${from}`,
    `${day}T${to}`,
    "RRULE:FREQ=WEEKLY",
    ...more,
  );
const notes = ({ lines }: { lines: { day: string; note: string }[] }) =>
  lines.map(({ day, note }) => `${day} ${note}`);
/** Clockify refuses each request with this method while `on` is true. */
const refusing = (method: string) => {
  const refusal = { on: false };
  const transport = (
    request: Request,
    next: (request: Request) => Promise<Response>,
  ) =>
    refusal.on && request.method === method
      ? Promise.resolve(
          Response.json(
            { code: 1003, message: "Can't edit locked time entry." },
            { status: 403 },
          ),
        )
      : next(request);
  return { refusal, transport };
};

/** Clockify does each request with this method while `on` is true, but the answer and each read after it are lost. */
const losing = (method: string) => {
  const loss = { on: false, blind: false };
  const transport = async (
    request: Request,
    next: (request: Request) => Promise<Response>,
  ) => {
    if (loss.blind && request.method === "GET")
      return new Response(null, { status: 500 });
    const answer = await next(request);
    if (!loss.on || request.method !== method) return answer;
    loss.blind = true;
    return new Response("Bad gateway", { status: 502 });
  };
  return { loss, transport };
};

test("a moved, shortened and renamed event changes its one entry", async (t) => {
  const world = await open(t, {
    calendar: [event("a@x", "Acme call", "20261207T090000", "20261207T100000")],
  });
  assert.equal(await world.accept(), "Entries: 1 created.");
  const [{ id } = { id: "" }] = world.entries();
  world.events = [
    event("a@x", "Acme talk", "20261209T140000", "20261209T143000"),
  ];
  const [line] = (await world.page()).lines;
  assert.equal(
    line?.now,
    "2026-12-07 09:00–10:00 · Acme call · Public Project",
  );
  assert.equal(
    line.after,
    "2026-12-09 14:00–14:30 · Acme talk · Public Project",
  );
  assert.equal(line.note, "The entry moves from 2026-12-07 to 2026-12-09.");
  assert.equal(await world.accept(), "Entries: 1 changed.");
  assert.deepEqual(world.times(), ["2026-12-09T14:00 14:30 Acme talk"]);
  assert.equal(world.entries()[0]?.id, id);
  assert.deepEqual(notes(await world.page()), ["2026-12-09 In step."]);
});

for (const from of ["old", "new"])
  test(`an event moves into another week when the ${from} week is accepted`, async (t) => {
    const world = await open(t, {
      calendar: [
        event("a@x", "Acme call", "20261207T090000", "20261207T100000"),
      ],
    });
    await world.accept();
    world.events = [
      event("a@x", "Acme call", "20261217T090000", "20261217T100000"),
    ];
    const day = from === "old" ? "2026-12-09" : "2026-12-16";
    assert.equal(await world.accept(day), "Entries: 1 changed.");
    assert.deepEqual(world.times(), ["2026-12-17T09:00 10:00 Acme call"]);
    assert.deepEqual((await world.page()).lines, []);
    assert.deepEqual(notes(await world.page(NEXT_WEEK)), [
      "2026-12-17 In step.",
    ]);
  });

test("the entry of a deleted event goes with the next accept", async (t) => {
  const world = await open(t, {
    calendar: [
      event("a@x", "Acme call", "20261207T090000", "20261207T100000"),
      mondays("20261201", "110000", "120000"),
    ],
  });
  await world.accept();
  world.events = [
    event(
      "a@x",
      "Acme call",
      "20261207T090000",
      "20261207T100000",
      "STATUS:CANCELLED",
    ),
    mondays("20261201", "110000", "120000", "EXDATE:20261208T110000"),
  ];
  const { lines } = await world.page();
  assert.deepEqual(
    lines.map(({ after }) => after),
    ["Deleted", "Deleted"],
  );
  assert.equal(world.entries().length, 2);
  assert.equal(await world.accept(), "Entries: 2 deleted.");
  assert.deepEqual(world.times(), []);
});

// The seven cases that an earlier build of this add-on got wrong.

test("a series that moves as a whole is not there twice", async (t) => {
  const world = await open(t, {
    calendar: [mondays("20261130", "090000", "100000")],
  });
  await world.accept();
  await world.accept("2026-12-16");
  // "All events": each original start changes.
  world.events = [mondays("20261201", "140000", "150000")];
  assert.deepEqual(notes(await world.page()), [
    "2026-12-08 The entry moves from 2026-12-07 to 2026-12-08.",
  ]);
  assert.equal(await world.accept(), "Entries: 1 changed.");
  assert.equal(await world.accept("2026-12-16"), "Entries: 1 changed.");
  assert.deepEqual(world.times(), [
    "2026-12-08T14:00 15:00 Acme review",
    "2026-12-15T14:00 15:00 Acme review",
  ]);
});

test("a series that moves from one event on is not there twice", async (t) => {
  const world = await open(t, {
    calendar: [mondays("20261130", "090000", "100000")],
  });
  await world.accept();
  await world.accept("2026-12-16");
  // "This and following": the series ends, and Google makes a new event for the rest.
  world.events = [
    mondays("20261130", "090000", "100000").replace(
      "FREQ=WEEKLY",
      "FREQ=WEEKLY;UNTIL=20261213T225959Z",
    ),
    mondays("20261216", "160000", "170000").replace(
      "UID:s@x",
      "UID:s_R20261214T090000@x",
    ),
  ];
  assert.deepEqual(notes(await world.page()), ["2026-12-07 In step."]);
  assert.equal(await world.accept("2026-12-16"), "Entries: 1 changed.");
  assert.deepEqual(world.times(), [
    "2026-12-07T09:00 10:00 Acme review",
    "2026-12-16T16:00 17:00 Acme review",
  ]);
});

test("an occurrence that its series lost does not become the next one", async (t) => {
  const review = (day: string) =>
    event(
      "s@x",
      "Acme review",
      `${day}T090000`,
      `${day}T100000`,
      "RRULE:FREQ=WEEKLY;BYDAY=MO,TU",
    );
  const world = await open(t, { calendar: [review("20261130")] });
  await world.accept("2026-12-07", "day");
  // The series begins one week later, on a Tuesday. It still has its Mondays.
  world.events = [review("20261208")];
  assert.deepEqual(notes(await world.page()), [
    "2026-12-07 The calendar does not have the event on this day. The entry is deleted.",
    "2026-12-08 New entry.",
  ]);
});

test("a series with a part that cannot be read stays as it is", async (t) => {
  const world = await open(t, {
    calendar: [mondays("20261130", "090000", "100000")],
  });
  await world.accept();
  // The rest of the series gets a rule that is not read, and the occurrence of 7 December moves.
  world.events = [
    mondays("20261130", "090000", "100000").replace(
      "FREQ=WEEKLY",
      "FREQ=WEEKLY;UNTIL=20261213T225959Z",
    ),
    event(
      "s@x",
      "Acme review",
      "20261209T110000",
      "20261209T120000",
      "RECURRENCE-ID:20261207T090000",
    ),
    mondays("20261214", "090000", "100000")
      .replace("UID:s@x", "UID:s_R20261214T090000@x")
      .replace("FREQ=WEEKLY", "FREQ=WEEKLY;BYSETPOS=1"),
  ];
  const { lines, text } = await world.page();
  assert.deepEqual(lines, []);
  assert.match(text, /There is nothing to accept/);
  assert.match(text, /Acme review: Its repeat rule is of a kind that is not/);
  await world.accept();
  assert.deepEqual(world.times(), ["2026-12-07T09:00 10:00 Acme review"]);
});

for (const [unit, from, to, day] of [
  ["MONTHLY", "20261107", "20261117", "2026-12-17"],
  ["YEARLY", "20251207", "20251117", "2026-11-17"],
] as const)
  test(`a ${unit.toLowerCase()} series that moves to another week keeps its one entry`, async (t) => {
    const series = (start: string) =>
      event(
        "m@x",
        "Acme invoice",
        `${start}T090000`,
        `${start}T100000`,
        `RRULE:FREQ=${unit}`,
      );
    const world = await open(t, { calendar: [series(from)] });
    await world.accept();
    const [{ id } = { id: "" }] = world.entries();
    world.events = [series(to)];
    // The person opens only the new week.
    assert.equal(await world.accept(day), "Entries: 1 changed.");
    assert.deepEqual(world.times(), [`${day}T09:00 10:00 Acme invoice`]);
    assert.equal(world.entries()[0]?.id, id);
  });

for (const status of [502, 408])
  test(`an entry whose create got ${status} is not made again after an edit`, async (t) => {
    let lose = false;
    const world = await open(t, {
      calendar: [
        event("a@x", "Acme call", "20261207T090000", "20261207T100000"),
      ],
      async transport(request, next) {
        const answer = await next(request);
        if (!lose || request.method !== "POST") return answer;
        lose = false;
        // The person edits the new entry before the add-on can look for it.
        await world.edit({ description: "Acme call, with Ann" });
        return Response.json({ message: "Something failed" }, { status });
      },
    });
    lose = true;
    assert.equal(
      await world.accept(),
      "Entries: none written. Not written: 1. The plan says why.",
    );
    const [line] = (await world.page()).lines;
    assert.match(
      line?.note ?? "",
      /^Clockify did not say whether it made this/,
    );
    await world.accept();
    world.events = [
      event("a@x", "Acme call", "20261208T090000", "20261208T100000"),
    ];
    await world.accept();
    assert.deepEqual(world.times(), [
      "2026-12-07T09:00 10:00 Acme call, with Ann",
    ]);
    // When the person looked and found nothing, they bring it in.
    await world.press("choose", line?.button);
    assert.equal(await world.accept(), "Entries: 1 created.");
  });

test("an entry that is being written is not offered again", async (t) => {
  const during: string[] = [];
  const world = await open(t, {
    calendar: [event("a@x", "Acme call", "20261207T090000", "20261207T100000")],
    async transport(request, next) {
      if (request.method === "POST") during.push(...notes(await world.page()));
      return next(request);
    },
  });
  await world.accept();
  assert.deepEqual(during, [
    "2026-12-07 The entry is being written now. Open the page again in two minutes.",
  ]);
});

test("an accept that ended early does not keep its line for ever", async (t) => {
  const world = await open(t, {
    calendar: [event("a@x", "Acme call", "20261207T090000", "20261207T100000")],
  });
  await world.press("choose", (await world.page()).lines[0]?.button);
  // The row as an accept leaves it that ends before it has an answer.
  await world.twin.db?.run({
    sql: "UPDATE calendar_pieces SET state = 'creating'",
    params: [],
  });
  assert.match(notes(await world.page())[0] ?? "", /being written now/);
  await world.twin.clock.advance(2 * 60_000);
  const [line] = (await world.page()).lines;
  assert.match(line?.note ?? "", /^Clockify did not say whether it made this/);
  await world.press("choose", line?.button);
  assert.equal(await world.accept(), "Entries: 1 created.");
});

test("a create that lost its answer finds its own entry", async (t) => {
  const { loss, transport } = losing("POST");
  const world = await open(t, {
    calendar: [event("a@x", "Acme call", "20261207T090000", "20261207T100000")],
    transport,
  });
  loss.on = true;
  assert.match(await world.accept(), /^Entries: none written/);
  loss.on = loss.blind = false;
  assert.deepEqual(notes(await world.page()), ["2026-12-07 In step."]);
  // It is the entry of the event, so it follows a move.
  world.events = [
    event("a@x", "Acme call", "20261208T090000", "20261208T100000"),
  ];
  await world.accept();
  assert.deepEqual(world.times(), ["2026-12-08T09:00 10:00 Acme call"]);
});

test("a create that lost its answer finds its entry from the week of a move", async (t) => {
  const { loss, transport } = losing("POST");
  const world = await open(t, {
    calendar: [event("a@x", "Acme call", "20261207T090000", "20261207T100000")],
    transport,
  });
  loss.on = true;
  await world.accept();
  loss.on = loss.blind = false;
  world.events = [
    event("a@x", "Acme call", "20261216T090000", "20261216T100000"),
  ];
  assert.deepEqual(notes(await world.page(NEXT_WEEK)), [
    "2026-12-16 The entry moves from 2026-12-07 to 2026-12-16.",
  ]);
  assert.equal(await world.accept("2026-12-16"), "Entries: 1 changed.");
  assert.deepEqual(world.times(), ["2026-12-16T09:00 10:00 Acme call"]);
});

test("an entry that the person edits after its create lost the answer gets no second one", async (t) => {
  const { loss, transport } = losing("POST");
  const world = await open(t, {
    calendar: [event("a@x", "Acme call", "20261207T090000", "20261207T100000")],
    transport,
  });
  loss.on = true;
  await world.accept();
  loss.on = loss.blind = false;
  await world.edit({ description: "Acme call with Ann" });
  // The page names it each time, and only the person can bring the event in again.
  for (let opening = 0; opening < 2; opening++) {
    const page = await world.page();
    assert.match(
      page.lines[0]?.note ?? "",
      /^Clockify did not say whether it made this/,
    );
    assert.match(page.text, /There is nothing to accept\./);
    await world.accept();
  }
  assert.deepEqual(world.times(), [
    "2026-12-07T09:00 10:00 Acme call with Ann",
  ]);
});

for (const [how, moved, note] of [
  ["to another day", mondays("20261201", "090000", "100000"), "2026-12-08"],
  ["to another time", mondays("20261130", "140000", "150000"), "2026-12-07"],
] as const)
  test(`a series that moves ${how} makes no second entry for the one that waits for the person`, async (t) => {
    const { loss, transport } = losing("POST");
    const world = await open(t, {
      calendar: [mondays("20261130", "090000", "100000")],
      transport,
    });
    await world.accept("2026-12-01");
    loss.on = true;
    await world.accept();
    loss.on = loss.blind = false;
    await world.edit({ description: "Acme review with Ann" }, "2026-12-07");
    world.events = [moved];
    assert.deepEqual(notes(await world.page()), [
      `${note} Clockify did not say whether it made this entry. Look for it in Clockify. Bring the event in only when it is not there.`,
    ]);
    await world.accept("2026-12-01");
    await world.accept();
    assert.equal(world.entries().length, 2);
  });

test("a series of every second week that moves by one week makes no second entry for the one that waits", async (t) => {
  const { loss, transport } = losing("POST");
  const everySecond = (day: string, ...more: string[]) =>
    event(
      "s@x",
      "Acme review",
      `${day}T090000`,
      `${day}T100000`,
      "RRULE:FREQ=WEEKLY;INTERVAL=2",
      ...more,
    );
  const world = await open(t, {
    calendar: [everySecond("20261207")],
    transport,
  });
  loss.on = true;
  await world.accept();
  loss.on = loss.blind = false;
  await world.edit({ description: "Acme review with Ann" });
  world.events = [everySecond("20261214")];
  const [line] = (await world.page(NEXT_WEEK)).lines;
  assert.match(line?.note ?? "", /^Clockify did not say whether it made this/);
  await world.accept("2026-12-16");
  assert.deepEqual(world.times(), [
    "2026-12-07T09:00 10:00 Acme review with Ann",
  ]);
  // The next one of a series that lost only this occurrence is another event.
  world.events = [everySecond("20261207", "EXDATE:20261207T090000")];
  assert.deepEqual(notes(await world.page("day=2026-12-21&span=week")), [
    "2026-12-21 New entry.",
  ]);
});

for (const [how, rule, day] of [
  ["has one more meeting", "FREQ=WEEKLY;COUNT=2", "2026-12-14"],
  ["comes every 6 weeks", "FREQ=WEEKLY;INTERVAL=6", "2027-01-18"],
  ["comes every 3 months", "FREQ=MONTHLY;INTERVAL=3", "2027-03-07"],
] as const)
  test(`the next meeting is a new entry when a series that ${how} cancels the one that waits for the person`, async (t) => {
    const { loss, transport } = losing("POST");
    const review = (...more: string[]) =>
      event(
        "s@x",
        "Acme review",
        "20261207T090000",
        "20261207T100000",
        `RRULE:${rule}`,
        ...more,
      );
    const world = await open(t, { calendar: [review()], transport });
    loss.on = true;
    await world.accept();
    loss.on = loss.blind = false;
    await world.edit({ description: "Acme review with Ann" });
    world.events = [review("EXDATE:20261207T090000")];
    assert.deepEqual(notes(await world.page(`day=${day}&span=week`)), [
      `${day} New entry.`,
    ]);
    await world.accept(day);
    assert.deepEqual(world.times(), [
      "2026-12-07T09:00 10:00 Acme review with Ann",
      `${day}T09:00 10:00 Acme review`,
    ]);
  });

test("the next meeting is a new entry when the part of a split series before it cancels the one that waits", async (t) => {
  const { loss, transport } = losing("POST");
  const every6Weeks = (
    id: string,
    day: string,
    hour: string,
    ...end: string[]
  ) =>
    event(
      id,
      "Acme review",
      `${day}T${hour}0000`,
      `${day}T${hour}3000`,
      ["RRULE:FREQ=WEEKLY;INTERVAL=6", ...end].join(""),
      ...(end.length ? ["EXDATE:20261207T090000"] : []),
    );
  const world = await open(t, {
    calendar: [every6Weeks("s@google.com", "20261207", "09")],
    transport,
  });
  loss.on = true;
  await world.accept();
  loss.on = loss.blind = false;
  await world.edit({ description: "Acme review with Ann" });
  world.events = [
    every6Weeks("s@google.com", "20261207", "09", ";UNTIL=20270117T000000Z"),
    every6Weeks("s_R20270118T090000@google.com", "20270118", "11"),
  ];
  assert.deepEqual(notes(await world.page("day=2027-01-18&span=week")), [
    "2027-01-18 New entry.",
  ]);
});

test("a change that lost its answer is one of the add-on and not of the person", async (t) => {
  const { loss, transport } = losing("PUT");
  const world = await open(t, {
    calendar: [event("a@x", "Acme call", "20261207T090000", "20261207T100000")],
    transport,
  });
  await world.accept();
  world.events = [
    event("a@x", "Acme call", "20261208T090000", "20261208T100000"),
  ];
  loss.on = true;
  assert.match(await world.accept(), /^Entries: none written/);
  loss.on = loss.blind = false;
  assert.deepEqual(notes(await world.page()), ["2026-12-08 In step."]);
  world.events = [];
  assert.equal(await world.accept(), "Entries: 1 deleted.");
});

test("an event that moves again after a change without an answer still moves its entry", async (t) => {
  const { loss, transport } = losing("PUT");
  const call = (day: string) =>
    event("a@x", "Acme call", `${day}T090000`, `${day}T100000`);
  const world = await open(t, { calendar: [call("20261207")], transport });
  await world.accept();
  world.events = [call("20261208")];
  loss.on = true;
  assert.match(await world.accept(), /^Entries: none written/);
  loss.on = loss.blind = false;
  // Nobody opened the page between the two moves, so only the announced change says whose edit this was.
  world.events = [call("20261209")];
  assert.deepEqual(notes(await world.page()), [
    "2026-12-09 The entry moves from 2026-12-08 to 2026-12-09.",
  ]);
  assert.equal(await world.accept(), "Entries: 1 changed.");
  assert.deepEqual(world.times(), ["2026-12-09T09:00 10:00 Acme call"]);
});

test("an event that comes back after a delete without an answer gets an entry again", async (t) => {
  let lose = false;
  const call = event("a@x", "Acme call", "20261207T090000", "20261207T100000");
  const world = await open(t, {
    calendar: [call],
    async transport(request, next) {
      const answer = await next(request);
      return lose && request.method === "DELETE"
        ? new Response("Bad gateway", { status: 502 })
        : answer;
    },
  });
  await world.accept();
  world.events = [];
  lose = true;
  assert.equal(await world.accept(), "Entries: 1 deleted.");
  assert.deepEqual(world.times(), []);
  world.events = [call];
  assert.deepEqual(notes(await world.page()), ["2026-12-07 New entry."]);
});

test("an accept writes no entry into a week that the person did not open", async (t) => {
  const daily = (time: string, end: string, start = "20261116") =>
    event(
      "d@x",
      "Acme standup",
      `${start}T${time}`,
      `${start}T${end}`,
      WEEKDAYS,
    );
  const world = await open(t, { calendar: [daily("090000", "091500")] });
  await world.accept();
  const days = ["07", "08", "09", "10", "11"];
  // The new time is nearer to the day before, and then the series loses its Monday.
  world.events = [daily("230000", "231500", "20261115")];
  assert.equal(await world.accept(), "Entries: 5 changed.");
  assert.deepEqual(
    world.times(),
    days.map((day) => `2026-12-${day}T23:00 23:15 Acme standup`),
  );
  world.events = [
    daily("230000", "231500", "20261115").replace("BYDAY=MO,", "BYDAY="),
  ];
  assert.equal(await world.accept(), "Entries: 1 deleted.");
  assert.deepEqual(
    world.times(),
    days.slice(1).map((day) => `2026-12-${day}T23:00 23:15 Acme standup`),
  );
  // A long event has days in two weeks. Only the opened one is written.
  world.events = [event("l@x", "Acme fair", "20261210", "20261217")];
  await world.accept();
  assert.deepEqual(world.times(), [
    "2026-12-10T09:00 17:00 Acme fair",
    "2026-12-11T09:00 17:00 Acme fair",
  ]);
});

test("an occurrence that is accepted alone keeps its day", async (t) => {
  const daily = (time: string, ...more: string[]) =>
    event(
      "d@x",
      "Acme standup",
      `20261116T${time}`,
      `20261116T${time.replace("00", "15")}`,
      WEEKDAYS,
      ...more,
    );
  const world = await open(t, { calendar: [daily("090000")] });
  await world.accept("2026-12-09", "day");
  // 23:00 of the day before is nearer to 09:00 than 23:00 of the same day.
  world.events = [daily("230000")];
  await world.accept("2026-12-09", "day");
  assert.deepEqual(
    world.entries().map(({ timeInterval }) => timeInterval.start),
    ["2026-12-09T23:00:00Z"],
  );
  // A deleted occurrence does not move to the next day.
  world.events = [daily("230000", "EXDATE:20261209T230000")];
  assert.equal(await world.accept("2026-12-09", "day"), "Entries: 1 deleted.");
  assert.deepEqual(world.times(), []);
});

test("a move that Clockify refused stays in the plan of both weeks", async (t) => {
  const { refusal, transport } = refusing("PUT");
  const world = await open(t, {
    calendar: [event("a@x", "Acme call", "20261207T090000", "20261207T100000")],
    transport,
  });
  await world.accept();
  world.events = [
    event("a@x", "Acme call", "20261217T090000", "20261217T100000"),
  ];
  refusal.on = true;
  assert.equal(
    await world.accept(),
    "Entries: none written. Not written: 1. The plan says why.",
  );
  for (const query of [undefined, NEXT_WEEK])
    assert.deepEqual(notes(await world.page(query)), [
      "2026-12-17 The entry moves from 2026-12-07 to 2026-12-17. Last time: Clockify refused it: Can't edit locked time entry.",
    ]);
  assert.deepEqual(world.times(), ["2026-12-07T09:00 10:00 Acme call"]);
  refusal.on = false;
  assert.equal(await world.accept(), "Entries: 1 changed.");
});

test("the reason of a refusal goes away when it is no longer true", async (t) => {
  const { refusal, transport } = refusing("POST");
  const world = await open(t, {
    calendar: [event("a@x", "Acme call", "20261207T090000", "20261207T100000")],
    transport,
  });
  refusal.on = true;
  await world.accept();
  assert.match((await world.page()).text, /locked time entry/);
  refusal.on = false;
  await world.accept();
  assert.doesNotMatch((await world.page()).text, /locked time entry/);
  // The person deletes the entry and wants it again: the plan is as it was before the refusal.
  const [{ id } = { id: "" }] = world.entries();
  await world.twin.user("DELETE", `/time-entries/${id}`);
  const [line] = (await world.page()).lines;
  await world.press("choose", line?.button);
  const page = await world.page();
  assert.deepEqual(notes(page), ["2026-12-07 New entry."]);
});

test("an event that the person left out stays out when its series moves", async (t) => {
  const world = await open(t, {
    calendar: [mondays("20261130", "090000", "100000")],
  });
  const [line] = (await world.page()).lines;
  await world.press("choose", line?.button);
  assert.deepEqual(notes(await world.page()), ["2026-12-07 You left it out."]);
  await world.accept("2026-12-16");
  world.events = [mondays("20261201", "140000", "150000")];
  const page = await world.page();
  assert.deepEqual(notes(page), ["2026-12-08 You left it out."]);
  await world.accept();
  assert.equal(world.entries().length, 1);
  await world.press("choose", page.lines[0]?.button);
  assert.equal(await world.accept(), "Entries: 1 created.");
});

test("a workspace that requires a task asks for a rule with a task", async (t) => {
  const world = await open(t, {
    calendar: [event("a@x", "Acme call", "20261207T090000", "20261207T100000")],
    settings: { forceProjects: true, forceTasks: true },
  } as object);
  const { lines, text } = await world.page();
  assert.deepEqual(notes({ lines }), [
    "2026-12-07 Not written. This workspace requires a task. Add the rule acme again with it.",
  ]);
  assert.match(text, /There is nothing to accept/);
  await world.press("addRule", {
    keyword: "acme",
    project: world.project,
    task: "public task",
  });
  assert.equal(await world.accept(), "Entries: 1 created.");
  assert.ok(world.entries()[0]?.taskId);
});
