import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertSigned,
  entry,
  HOUR_MS,
  isReport,
  lab,
  OWNER,
  PROJECTS,
  secretOf,
  TOKYO,
  type Lab,
  type Transport,
} from "./lab.js";
import { startTwin } from "./twin.js";

// These tests were first written from the text of the add-on's pages, its spec and the recorded behaviour of Clockify.
// Some of them were corrected after the handlers were read. Each expected number is worked out by hand from the entries in the test.

const MEMBER = "0000000000000000000000b2";
const DAY_MS = 24 * HOUR_MS;

/** The rows of the page's table with this caption, as text. */
function table(page: string, caption: string): string[][] {
  const start = page.indexOf(`<caption>${caption}</caption>`);
  assert.ok(start >= 0, `The page has the table ${caption}.`);
  const body = page.slice(start, page.indexOf("</table>", start));
  return [...body.matchAll(/<tr>(.*?)<\/tr>/gs)]
    .slice(1)
    .map(([, row = ""]) =>
      [...row.matchAll(/<t[hd][^>]*>(.*?)<\/t[hd]>/gs)].map(([, cell = ""]) =>
        cell.trim(),
      ),
    );
}

const sorted = (rows: string[][]) =>
  [...rows].sort(([a = ""], [b = ""]) => a.localeCompare(b));

/** Save the settings, by default each Monday at 09:00 in Tokyo with the receiver as the webhook URL. */
async function save(app: Lab, settings: object = {}) {
  const saved = await app.save({
    ...TOKYO,
    destination: app.receiver.url,
    ...settings,
  });
  assert.equal(saved.code, 200, JSON.stringify(saved.body));
}

/** Act as the workspace owner on the emulated Clockify REST API. */
async function person(app: Lab, method: string, path: string, body?: object) {
  const { clock } = app;
  const response = await clock.fetch(
    `${clock.backendUrl}/workspaces/${clock.workspaceId}${path}`,
    {
      method,
      headers: { "content-type": "application/json" },
      ...(body && { body: JSON.stringify(body) }),
    },
  );
  assert.ok(response.ok, `${method} ${path}: ${await response.clone().text()}`);
  return response;
}

/**
 * Remove the two entries that the emulator adds on the day before its clock, Sunday 2026-12-13. They have no rate, so the
 * emulator refuses a report with them.
 */
function removeOwnEntriesOfEmulator(app: Lab) {
  const { entries } = app.clock.state;
  const kept = entries.filter(({ hourlyRate }) => hourlyRate);
  assert.equal(entries.length - kept.length, 2);
  entries.splice(0, entries.length, ...kept);
}

/**
 * Clockify sends the exact earnedAmount of a row beside its rounded amount (spec/evidence/recordings/reports.json,
 * row 33: 416.625 and 417). The emulator leaves the field out, so this transport adds hours times the rate.
 */
const recordedEarnings: Transport = (clock) => async (input, init) => {
  const request = new Request(input, init);
  const response = await clock.fetch(request);
  if (!isReport(request) || !response.ok) return response;
  const report = (await response.json()) as {
    timeentries: { rate: number; timeInterval: { duration: number } }[];
  };
  return Response.json(
    {
      ...report,
      timeentries: report.timeentries.map((row) => ({
        ...row,
        earnedAmount: (row.timeInterval.duration / 3600) * row.rate,
        earnedRate: row.rate,
      })),
    },
    { headers: response.headers },
  );
};

/**
 * Clockify counts an entry in the range that holds its start, with its whole duration, also when it ends after the
 * range (observed claim data.range-crossing of the behaviour model). The emulator answers 501 for such an entry.
 * This transport asks the emulator for one day more on each side and keeps the rows that Clockify returns.
 */
const recordedCrossing: Transport = (clock) => async (input, init) => {
  const request = new Request(input, init);
  if (!isReport(request)) return clock.fetch(request);
  const body = (await request.clone().json()) as {
    dateRangeStart: string;
    dateRangeEnd: string;
    timeZone: string;
  };
  assert.equal(body.timeZone, "Asia/Tokyo");
  const move = (bound: string, ms: number) =>
    new Date(Date.parse(bound) + ms).toISOString();
  const response = await clock.fetch(
    new Request(request, {
      body: JSON.stringify({
        ...body,
        dateRangeStart: move(body.dateRangeStart, -DAY_MS),
        dateRangeEnd: move(body.dateRangeEnd, DAY_MS),
      }),
    }),
  );
  assert.equal(response.status, 200, await response.clone().text());
  const report = (await response.json()) as {
    totals: [Record<string, unknown> | null];
    timeentries: {
      billable: boolean;
      amount: number;
      timeInterval: { start: string; duration: number };
    }[];
  };
  // The bounds are wall-clock times in Tokyo, nine hours before UTC, and both are inclusive.
  const from = Date.parse(body.dateRangeStart) - 9 * HOUR_MS;
  const to = Date.parse(body.dateRangeEnd) - 9 * HOUR_MS;
  const rows = report.timeentries.filter(({ timeInterval }) => {
    const start = Date.parse(timeInterval.start);
    return from <= start && start <= to;
  });
  const sum = (part: (row: (typeof rows)[number]) => number) =>
    rows.reduce((total, row) => total + part(row), 0);
  const amount = sum((row) => row.amount);
  const usd = [{ currency: "USD", amount }];
  return Response.json(
    {
      totals: [
        rows.length === 0
          ? null
          : {
              ...report.totals[0],
              totalTime: sum((row) => row.timeInterval.duration),
              totalBillableTime: sum((row) =>
                row.billable ? row.timeInterval.duration : 0,
              ),
              entriesCount: rows.length,
              amounts: [
                { type: "EARNED", value: amount, amountByCurrency: usd },
              ],
              totalAmount: amount,
              totalAmountByCurrency: usd,
            },
      ],
      timeentries: rows,
    },
    { headers: { "Last-Page": "true" } },
  );
};

test("The report has the time and the billable amount of each project and each user, on the page and signed at the webhook URL", async () => {
  await using app = await lab({
    store: "sqlite",
    entries: [
      // 2 h at 100.00 = 200.00
      entry({
        userId: OWNER,
        projectId: PROJECTS.joined,
        start: "2026-12-07T01:00:00Z",
        end: "2026-12-07T03:00:00Z",
        rate: 10000,
      }),
      // 1 h 15 min, not billable
      entry({
        userId: OWNER,
        projectId: PROJECTS.hidden,
        start: "2026-12-08T01:00:00Z",
        end: "2026-12-08T02:15:00Z",
      }),
      // 1 h 30 min at 80.00 = 120.00
      entry({
        userId: MEMBER,
        projectId: PROJECTS.joined,
        start: "2026-12-09T01:00:00Z",
        end: "2026-12-09T02:30:00Z",
        rate: 8000,
      }),
      // 45 min at 60.00 = 45.00
      entry({
        userId: MEMBER,
        projectId: PROJECTS.public,
        start: "2026-12-10T01:00:00Z",
        end: "2026-12-10T01:45:00Z",
        rate: 6000,
      }),
    ],
  });
  await save(app);
  await app.run();
  const page = await app.page();
  assert.deepEqual(table(page, "Weekly reports"), [
    [
      "2026-12-06 to 2026-12-12 (Asia/Tokyo)",
      "Ready",
      "5.50 h",
      "4.25 h",
      "$365.00",
      "Delivered",
    ],
  ]);
  assert.deepEqual(sorted(table(page, "Projects")), [
    ["Hidden Project", "1.25 h", "0.00 h", "$0.00"],
    ["Joined Project", "3.50 h", "3.50 h", "$320.00"],
    ["Public Project", "0.75 h", "0.75 h", "$45.00"],
  ]);
  assert.deepEqual(sorted(table(page, "Users")), [
    ["Mock User", "3.25 h", "2.00 h", "$200.00"],
    ["Other User", "2.25 h", "2.25 h", "$165.00"],
  ]);
  const [sent, ...more] = app.receiver.received;
  assert.ok(sent);
  assert.equal(more.length, 0);
  assertSigned(sent, secretOf(await app.page("/settings")));
  const { totals } = JSON.parse(sent.body) as { totals: unknown };
  assert.deepEqual(totals, {
    seconds: 19800,
    billableSeconds: 15300,
    billableAmount: {
      kind: "known",
      byCurrency: [{ currency: "USD", minor: 36500 }],
    },
  });
});

test("The billable amount equals Clockify's own total to the cent, and two currencies are not added", async () => {
  // One minute at 10.00 an hour is 16.67 cents. Three of them are 50 cents, not three times 17.
  const minute = (userId: string, projectId: string, day: string) =>
    entry({
      userId,
      projectId,
      start: `2026-12-${day}T01:00:00Z`,
      end: `2026-12-${day}T01:01:00Z`,
      rate: 1000,
    });
  const euro = entry({
    userId: MEMBER,
    projectId: PROJECTS.public,
    start: "2026-12-10T01:00:00Z",
    end: "2026-12-10T03:00:00Z",
    rate: 7500,
  });
  const eur = (amount: number) => ({ amount, currency: "EUR" });
  await using app = await lab({
    store: "sqlite",
    transport: recordedEarnings,
    entries: [
      minute(OWNER, PROJECTS.joined, "07"),
      minute(OWNER, PROJECTS.joined, "08"),
      minute(MEMBER, PROJECTS.joined, "09"),
      { ...euro, hourlyRate: eur(7500), costRate: eur(0) },
    ],
  });
  app.clock.configure({
    currencies: [{ code: "USD", isDefault: true }, { code: "EUR" }],
  });
  await save(app);
  await app.run();
  const [sent] = app.receiver.received;
  assert.ok(sent, JSON.stringify(await app.weeks()));
  const report = JSON.parse(sent.body) as {
    totals: { billableAmount: { byCurrency: { currency: string }[] } };
    projects: { subject: { name?: string }; billableAmount: unknown }[];
  };
  assert.deepEqual(
    [...report.totals.billableAmount.byCurrency].sort((a, b) =>
      a.currency.localeCompare(b.currency),
    ),
    [
      { currency: "EUR", minor: 15000 },
      { currency: "USD", minor: 50 },
    ],
  );
  const joined = report.projects.find(
    ({ subject }) => subject.name === "Joined Project",
  );
  assert.deepEqual(joined?.billableAmount, {
    kind: "known",
    byCurrency: [{ currency: "USD", minor: 50 }],
  });
});

test("Each line is rounded once, a half cent up, and the page says that rounded lines can differ from the total", async () => {
  const work = (
    projectId: string,
    minute: number,
    seconds: number,
    rate: number,
  ) =>
    entry({
      userId: OWNER,
      projectId,
      start: `2026-12-07T01:${String(minute).padStart(2, "0")}:00Z`,
      end: `2026-12-07T01:${String(minute).padStart(2, "0")}:${String(seconds).padStart(2, "0")}Z`,
      rate,
    });
  await using app = await lab({
    store: "sqlite",
    transport: recordedEarnings,
    entries: [
      // 30 times 20 s at 33.33 is 10 min at 33.33: 555.5 cents, so 5.56.
      ...Array.from({ length: 30 }, (_, minute) =>
        work(PROJECTS.joined, minute, 20, 3333),
      ),
      // 30 s at 20.00 is 16.67 cents, so 0.17, on each of two projects.
      work(PROJECTS.public, 40, 30, 2000),
      work(PROJECTS.hidden, 41, 30, 2000),
    ],
  });
  await save(app);
  await app.run();
  const page = await app.page();
  // 555.5 + 16.67 + 16.67 = 588.83 cents. The lines show 5.56 + 0.17 + 0.17 = 5.90.
  assert.equal(table(page, "Weekly reports")[0]?.[4], "$5.89");
  assert.deepEqual(
    sorted(table(page, "Projects")).map(([name, , , amount]) => [name, amount]),
    [
      ["Hidden Project", "$0.17"],
      ["Joined Project", "$5.56"],
      ["Public Project", "$0.17"],
    ],
  );
  assert.match(
    page.replaceAll(/\s+/g, " "),
    /Each line is rounded on its own, so the lines can add up to a little more or less than the total\./,
  );
});

test("An entry across midnight counts whole, and one across the end of the week counts once, in the week where it starts", async () => {
  await using app = await lab({
    store: "sqlite",
    transport: recordedCrossing,
    entries: [
      // Saturday 23:30 to Sunday 00:30 in Tokyo: the week before.
      entry({
        userId: OWNER,
        projectId: PROJECTS.joined,
        start: "2026-12-05T14:30:00Z",
        end: "2026-12-05T15:30:00Z",
        rate: 10000,
      }),
      // Tuesday 23:00 to Wednesday 01:00 in Tokyo: 2 h at 50.00.
      entry({
        userId: MEMBER,
        projectId: PROJECTS.public,
        start: "2026-12-08T14:00:00Z",
        end: "2026-12-08T16:00:00Z",
        rate: 5000,
      }),
      // Saturday 22:00 to Sunday 01:00 in Tokyo: 3 h at 100.00.
      entry({
        userId: OWNER,
        projectId: PROJECTS.joined,
        start: "2026-12-12T13:00:00Z",
        end: "2026-12-12T16:00:00Z",
        rate: 10000,
      }),
      // Monday 12:00 to 13:00 in Tokyo, in the next week: 1 h at 50.00.
      entry({
        userId: MEMBER,
        projectId: PROJECTS.public,
        start: "2026-12-14T03:00:00Z",
        end: "2026-12-14T04:00:00Z",
        rate: 5000,
      }),
    ],
  });
  removeOwnEntriesOfEmulator(app);
  await save(app);
  await app.run();
  await app.clock.advance(7 * DAY_MS);
  await app.run();
  assert.deepEqual(
    table(await app.page(), "Weekly reports")
      .map((row) => row.slice(0, 5))
      .sort(([a = ""], [b = ""]) => a.localeCompare(b)),
    [
      [
        "2026-12-06 to 2026-12-12 (Asia/Tokyo)",
        "Ready",
        "5.00 h",
        "5.00 h",
        "$400.00",
      ],
      [
        "2026-12-13 to 2026-12-19 (Asia/Tokyo)",
        "Ready",
        "1.00 h",
        "1.00 h",
        "$50.00",
      ],
    ],
  );
});

test("The week starts and ends at midnight in the chosen time zone, also at a month end and a clock change", async (t) => {
  // Monday 10:00 in New York. The clocks went back on Sunday 2026-11-01, so that week starts at 04:00Z and ends at 05:00Z.
  const now = "2026-11-09T15:00:00Z";
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(now) });
  const twin = await startTwin(t, {
    now,
    seed: {
      entries: [
        // Saturday 31 October, 23:00 to 23:30: the week before.
        entry({
          userId: OWNER,
          projectId: PROJECTS.joined,
          start: "2026-11-01T03:00:00Z",
          end: "2026-11-01T03:30:00Z",
          rate: 10000,
        }),
        // Sunday 1 November, 00:15 to 00:45.
        entry({
          userId: OWNER,
          projectId: PROJECTS.joined,
          start: "2026-11-01T04:15:00Z",
          end: "2026-11-01T04:45:00Z",
          rate: 10000,
        }),
        // Saturday 7 November, 23:15 to 23:45.
        entry({
          userId: MEMBER,
          projectId: PROJECTS.public,
          start: "2026-11-08T04:15:00Z",
          end: "2026-11-08T04:45:00Z",
          rate: 4000,
        }),
        // Sunday 8 November, 00:15 to 00:45: the week after.
        entry({
          userId: MEMBER,
          projectId: PROJECTS.public,
          start: "2026-11-08T05:15:00Z",
          end: "2026-11-08T05:45:00Z",
          rate: 4000,
        }),
      ],
    },
  });
  const saved = await twin.call("/actions/save", {
    method: "POST",
    body: { ...TOKYO, timeZone: "America/New_York", destination: "" },
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  for (const outcome of await twin.server.addon.runSchedules())
    if (outcome.status === "started") await outcome.completion;
  const page = await (
    await twin.clock.sendComponent("/components/reports")
  ).text();
  assert.deepEqual(
    table(page, "Weekly reports").map((row) => row.slice(0, 5)),
    [
      [
        "2026-11-01 to 2026-11-07 (America/New_York)",
        "Ready",
        "1.00 h",
        "1.00 h",
        "$70.00",
      ],
    ],
  );
});

test("The week starts on the first day of the week in the workspace settings", async () => {
  await using app = await lab({
    store: "sqlite",
    entries: [
      // Sunday 6 December in Tokyo: the week before.
      entry({
        userId: OWNER,
        projectId: PROJECTS.joined,
        start: "2026-12-06T01:00:00Z",
        end: "2026-12-06T02:00:00Z",
        rate: 10000,
      }),
      // Monday 7 December at 00:00 in Tokyo.
      entry({
        userId: OWNER,
        projectId: PROJECTS.joined,
        start: "2026-12-06T15:00:00Z",
        end: "2026-12-06T17:00:00Z",
        rate: 10000,
      }),
      // Sunday 13 December in Tokyo.
      entry({
        userId: MEMBER,
        projectId: PROJECTS.public,
        start: "2026-12-13T01:00:00Z",
        end: "2026-12-13T04:00:00Z",
      }),
    ],
  });
  removeOwnEntriesOfEmulator(app);
  app.clock.configure({ settings: { weekStart: "MONDAY" } });
  await save(app);
  await app.run();
  assert.deepEqual(
    table(await app.page(), "Weekly reports").map((row) => row.slice(0, 5)),
    [
      [
        "2026-12-07 to 2026-12-13 (Asia/Tokyo)",
        "Ready",
        "5.00 h",
        "2.00 h",
        "$200.00",
      ],
    ],
  );
});

test("An edited entry counts with its new time, a deleted entry and a timer of this week do not count, and a later change sends nothing again", async () => {
  const kept = entry({
    userId: MEMBER,
    projectId: PROJECTS.joined,
    start: "2026-12-07T01:00:00Z",
    end: "2026-12-07T02:00:00Z",
    rate: 10000,
  });
  const edited = entry({
    userId: OWNER,
    projectId: PROJECTS.public,
    start: "2026-12-08T01:00:00Z",
    end: "2026-12-08T02:00:00Z",
  });
  const deleted = entry({
    userId: OWNER,
    projectId: null,
    start: "2026-12-09T01:00:00Z",
    end: "2026-12-09T05:00:00Z",
  });
  await using app = await lab({
    store: "sqlite",
    entries: [kept, edited, deleted],
  });
  const change = (end: string) =>
    person(app, "PUT", `/time-entries/${edited.id}`, {
      start: "2026-12-08T01:00:00Z",
      end,
      billable: false,
      description: "Work",
      projectId: PROJECTS.public,
    });
  await change("2026-12-08T03:30:00Z");
  await person(app, "DELETE", `/time-entries/${deleted.id}`);
  // The timer runs since 09:30 on this Monday in Tokyo.
  await person(app, "POST", "/time-entries", {
    start: "2026-12-14T00:30:00Z",
    description: "Timer",
    projectId: PROJECTS.joined,
  });
  await save(app);
  await app.run();
  // 1 h at 100.00 and 2 h 30 min that are not billable.
  const expected = [
    "2026-12-06 to 2026-12-12 (Asia/Tokyo)",
    "Ready",
    "3.50 h",
    "1.00 h",
    "$100.00",
    "Delivered",
  ];
  assert.deepEqual(table(await app.page(), "Weekly reports"), [expected]);
  await change("2026-12-08T09:00:00Z");
  await app.clock.advance(HOUR_MS);
  await app.run();
  assert.deepEqual(table(await app.page(), "Weekly reports"), [expected]);
  assert.equal(app.receiver.received.length, 1);
});

test("The report comes at the chosen day and hour, once a week, and after a stop of three weeks only the newest week comes", async () => {
  await using app = await lab({ store: "sqlite" });
  const weeks = async () =>
    table(await app.page(), "Weekly reports")
      .map(([week = ""]) => week.slice(0, 10))
      .sort();
  // It is Monday 14 December, 10:00 in Tokyo. The last full week that is due on a Tuesday starts on 29 November.
  await save(app, { hour: 9, day: "Tuesday" });
  await app.run();
  assert.deepEqual(await weeks(), ["2026-11-29"], "after the first save");
  await app.clock.advance(22 * HOUR_MS);
  await app.run();
  assert.deepEqual(await weeks(), ["2026-11-29"], "Tuesday 08:00");
  for (let hour = 0; hour < 3; hour++) {
    await app.clock.advance(HOUR_MS);
    await app.run();
    assert.deepEqual(await weeks(), ["2026-11-29", "2026-12-06"]);
    assert.equal(app.receiver.received.length, 2);
  }
  await app.clock.advance(21 * DAY_MS);
  await app.run();
  await app.clock.advance(HOUR_MS);
  await app.run();
  assert.deepEqual(await weeks(), ["2026-11-29", "2026-12-06", "2026-12-27"]);
  assert.equal(app.receiver.received.length, 3);
});

test("With projects in the settings, by name or by ID, the report includes only their time", async () => {
  // The seeded week: Joined 2 h at 100.00 and 3 h at 50.00, Hidden 0.5 h at 20.00, Public 1 h, no project 0.5 h.
  await using app = await lab({ store: "sqlite" });
  await save(app, { projects: `Joined Project\n${PROJECTS.public}` });
  await app.run();
  const page = await app.page();
  assert.deepEqual(table(page, "Weekly reports")[0]?.slice(1, 5), [
    "Ready",
    "6.00 h",
    "5.00 h",
    "$350.00",
  ]);
  assert.deepEqual(sorted(table(page, "Projects")), [
    ["Joined Project", "5.00 h", "5.00 h", "$350.00"],
    ["Public Project", "1.00 h", "0.00 h", "$0.00"],
  ]);
});

test("When the receiver fails, the page says so and the add-on sends the same report again in one hour, three times at most", async () => {
  await using app = await lab({ store: "sqlite" });
  removeOwnEntriesOfEmulator(app);
  const delivery = async () =>
    table(await app.page(), "Weekly reports").map((row) => row.at(-1));
  await save(app);
  app.receiver.answer(503, "drop", 200);
  await app.run();
  assert.match((await delivery())[0] ?? "", /HTTP 503.*again in one hour/);
  await app.run();
  assert.equal(app.receiver.received.length, 1, "The hour is not over.");
  await app.clock.advance(HOUR_MS);
  await app.run();
  assert.match((await delivery())[0] ?? "", /not answer.*again in one hour/);
  await app.clock.advance(HOUR_MS);
  await app.run();
  assert.deepEqual(await delivery(), ["Delivered after 3 sends"]);
  const bodies = app.receiver.received.map(({ body }) => body);
  assert.equal(bodies.length, 3);
  assert.equal(new Set(bodies).size, 1, "The receiver can drop a repeat.");

  app.receiver.answer(500, 500, 500);
  await app.clock.advance(7 * DAY_MS);
  for (let hour = 0; hour < 5; hour++) {
    await app.run();
    await app.clock.advance(HOUR_MS);
  }
  assert.equal(app.receiver.received.length, 6);
  assert.ok(
    (await delivery()).some((text) => /^Not delivered\./.test(text ?? "")),
  );
});

test("When Clockify's answer lacks an entry, no report is sent, and the full report comes in the next hour", async () => {
  let answers = 0;
  await using app = await lab({
    store: "sqlite",
    transport: (clock) => async (input, init) => {
      const request = new Request(input, init);
      const response = await clock.fetch(request);
      if (!isReport(request) || ++answers > 1) return response;
      const report = (await response.json()) as { timeentries: unknown[] };
      return Response.json(
        { ...report, timeentries: report.timeentries.slice(1) },
        { headers: response.headers },
      );
    },
  });
  await save(app);
  await app.run();
  const [failed = []] = table(await app.page(), "Weekly reports");
  assert.match(failed[1] ?? "", /The add-on tries again in one hour\./);
  assert.deepEqual(failed.slice(2), ["", "", "", ""]);
  assert.equal(app.receiver.received.length, 0);
  await app.clock.advance(HOUR_MS);
  await app.run();
  assert.deepEqual(
    table(await app.page(), "Weekly reports").map((row) => row.slice(1)),
    [["Ready", "7.00 h", "5.50 h", "$360.00", "Delivered"]],
  );
  assert.equal(app.receiver.received.length, 1);
});

test("A member and a manager cannot open the reports or the settings, or save", async () => {
  await using app = await lab({ store: "sqlite" });
  await save(app);
  await app.run();
  for (const role of ["member", "team_manager", "project_manager"] as const) {
    for (const path of ["/components/reports", "/settings"]) {
      const page = await app.clock.sendComponent(path, { role });
      assert.equal(page.status, 403, `${role} ${path}`);
      assert.doesNotMatch(await page.text(), /360\.00|save-secret/);
    }
    const saved = await app.clock.sendFromComponent("/actions/save", {
      method: "POST",
      role,
      body: { ...TOKYO, destination: "", hour: 3 },
    });
    assert.equal(saved.status, 403, role);
  }
  assert.match(await app.page(), /each\s+Monday at 09:00 \(Asia\/Tokyo\)/);
});

test("Without a webhook URL the report stays on the page, and the settings refuse a URL that is not https on a public host", async () => {
  await using app = await lab({ store: "sqlite" });
  await save(app, { destination: "" });
  for (const destination of [
    "http://example.com/reports",
    "https://localhost/reports",
    "https://192.168.1.10/reports",
    "https://169.254.169.254/latest",
    "https://[::1]/reports",
  ]) {
    const { code, body } = await app.save({ ...TOKYO, destination });
    assert.equal(code, 400, destination);
    assert.ok(
      (body as { errors?: { destination?: string } }).errors?.destination,
      destination,
    );
  }
  await app.run();
  const [row = []] = table(await app.page(), "Weekly reports");
  assert.deepEqual(row.slice(1, 5), ["Ready", "7.00 h", "5.50 h", "$360.00"]);
  assert.notEqual(row[5], "Delivered");
  assert.equal(app.receiver.received.length, 0);
});
