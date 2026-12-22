import assert from "node:assert/strict";
import { test } from "node:test";
import { CalendarProblem, readCalendar } from "../src/lib/ics.js";
import { daysOf } from "../src/lib/series.js";
import { event, file } from "./calendar.js";

const ZONE = "Europe/Belgrade";
/** The starts of a calendar's occurrences from one day to another, in UTC. */
const starts = (text: string, from: string, to: string) =>
  readCalendar(text, ZONE)
    .series.flatMap((series) => series.occurrences(daysOf(from, to)))
    .map((item) =>
      item.allDay ? item.from : new Date(item.start).toISOString().slice(0, 16),
    )
    .sort();
const repeated = (rule: string, start = "20260130T090000", ...more: string[]) =>
  file(event("a@x", "A", start, start, `RRULE:${rule}`, ...more));

test("repeat rules give the days that a calendar shows", () => {
  const cases: [string, string, string[]][] = [
    [
      "FREQ=DAILY;INTERVAL=3;COUNT=3",
      "2026-03-31",
      ["01-30", "02-02", "02-05"],
    ],
    [
      "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR",
      "2026-02-20",
      ["01-30", "02-09", "02-13"],
    ],
    [
      "FREQ=WEEKLY;UNTIL=20260213T080000Z",
      "2026-03-31",
      ["01-30", "02-06", "02-13"],
    ],
    ["FREQ=WEEKLY;UNTIL=20260213T075959Z", "2026-03-31", ["01-30", "02-06"]],
    ["FREQ=WEEKLY;UNTIL=20260206", "2026-03-31", ["01-30", "02-06"]],
    ["FREQ=MONTHLY", "2026-05-31", ["01-30", "03-30", "04-30", "05-30"]],
    [
      "FREQ=MONTHLY;BYMONTHDAY=-1",
      "2026-03-31",
      ["01-30", "01-31", "02-28", "03-31"],
    ],
    ["FREQ=MONTHLY;BYDAY=-1FR", "2026-03-31", ["01-30", "02-27", "03-27"]],
    ["FREQ=MONTHLY;BYDAY=2TU", "2026-03-31", ["01-30", "02-10", "03-10"]],
    [
      "FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1",
      "2026-03-31",
      ["01-30", "02-27", "03-31"],
    ],
    ["FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30", "2026-05-31", ["01-30"]],
  ];
  for (const [rule, to, days] of cases)
    assert.deepEqual(
      starts(repeated(rule), "2026-01-01", to).map((at) => at.slice(5, 10)),
      days,
      rule,
    );
  assert.deepEqual(
    starts(repeated("FREQ=YEARLY", "20240229"), "2024-01-01", "2028-12-31"),
    ["2024-02-29", "2028-02-29"],
  );
  assert.deepEqual(
    starts(
      repeated("FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU", "20260329"),
      "2026-01-01",
      "2027-12-31",
    ),
    ["2026-03-29", "2027-03-28"],
  );
});

test("a series keeps its clock time over a clock change, and its exceptions", () => {
  const text = file(
    event(
      "a@x",
      "A",
      "20261019T090000",
      "20261019T100000",
      "RRULE:FREQ=WEEKLY",
      "EXDATE:20261102T090000",
      "RDATE:20261104T150000",
    ),
    event(
      "a@x",
      "A",
      "20261110T120000",
      "20261110T130000",
      "RECURRENCE-ID:20261109T080000Z",
    ),
    event(
      "a@x",
      "A",
      "20261116T090000",
      "20261116T100000",
      "RECURRENCE-ID:20261116T090000",
      "STATUS:CANCELLED",
    ),
  );
  assert.deepEqual(starts(text, "2026-10-19", "2026-11-23"), [
    "2026-10-19T07:00",
    "2026-10-26T08:00",
    "2026-11-04T14:00",
    "2026-11-10T11:00",
    "2026-11-23T08:00",
  ]);
});

test("a time zone of the file, such as one of Outlook, gives the right instant", () => {
  const zone = [
    "BEGIN:VTIMEZONE",
    "TZID:W. Europe Standard Time",
    ...[
      "STANDARD:16010101T030000:+0200:+0100:10",
      "DAYLIGHT:16010101T020000:+0100:+0200:3",
    ].flatMap((line) => {
      const [name, start, from, to, month] = line.split(":");
      return [
        `BEGIN:${name}`,
        `DTSTART:${start}`,
        `TZOFFSETFROM:${from}`,
        `TZOFFSETTO:${to}`,
        `RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=${month}`,
        `END:${name}`,
      ];
    }),
    "END:VTIMEZONE",
  ].join("\n");
  const at = (day: string) =>
    event("a@x", "A", "DAY", "DAY").replaceAll(
      /:DAY/g,
      `;TZID="W. Europe Standard Time":${day}T090000`,
    );
  assert.deepEqual(
    starts(file(zone, at("20260703")), "2026-07-03", "2026-07-03"),
    ["2026-07-03T07:00"],
  );
  assert.deepEqual(
    starts(file(zone, at("20261203")), "2026-12-03", "2026-12-03"),
    ["2026-12-03T08:00"],
  );
  const { series, unread } = readCalendar(file(at("20261203")), ZONE);
  assert.equal(series.length, 0);
  assert.equal(
    unread[0]?.reason,
    "Its time zone W. Europe Standard Time is not known.",
  );
});

test("long lines, escaped text and lengths are read", () => {
  const text = file(
    event(
      "a@x",
      "Plan\\, build\\n and",
      "20261207T090000",
      "20261207T100000",
      "DURATION:PT45M",
    )
      .replace(/DTEND.*\r\n/, "")
      .replace("SUMMARY:Plan", "SUMMARY;LANGUAGE=en:Pl\r\n an"),
    event("b@x", "", "20261207", "20261208"),
  );
  const items = readCalendar(text, ZONE).series.flatMap((series) =>
    series.occurrences(["2026-12-07"]),
  );
  assert.deepEqual(
    items.map(({ title }) => title),
    ["Plan, build and", "(No title)"],
  );
  assert.ok(items[0] && !items[0].allDay);
  assert.equal(items[0].end - items[0].start, 45 * 60_000);
});

test("an added occurrence has its own time, also a second one on a day", () => {
  const text = file(
    event(
      "a@x",
      "A",
      "20261207T090000",
      "20261207T100000",
      "RDATE;TZID=Europe/Berlin:20261207T160000,20261209T150000",
      "RDATE;TZID=Europe/Berlin:20261209T080000,20261207T090000",
    ).replace("DTSTART", "DTSTART;TZID=Europe/Berlin"),
  );
  assert.deepEqual(starts(text, "2026-12-01", "2026-12-31"), [
    "2026-12-07T08:00",
    "2026-12-07T15:00",
    "2026-12-09T07:00",
    "2026-12-09T14:00",
  ]);
});

test("of two versions of an event the newer one counts", () => {
  const version = (day: string, sequence: number) =>
    event("a@x", "A", `202612${day}`, "20261212", `SEQUENCE:${sequence}`);
  assert.deepEqual(
    starts(
      file(version("08", 2), version("07", 1)),
      "2026-12-01",
      "2026-12-31",
    ),
    ["2026-12-08"],
  );
});

test("a file with two calendars has the events of both", () => {
  const text = ["a@x", "b@x"].map((uid, index) =>
    file(event(uid, "A", `2026120${index + 7}`, `2026120${index + 8}`)),
  );
  assert.deepEqual(starts(text.join(""), "2026-12-01", "2026-12-31"), [
    "2026-12-07",
    "2026-12-08",
  ]);
});

test("an event that is not read is named with the reason", () => {
  const cases: [string, RegExp][] = [
    ["RRULE:FREQ=HOURLY", /repeats hourly/],
    ["RRULE:FREQ=YEARLY;BYWEEKNO=20", /BYWEEKNO/],
    ["RRULE:FREQ=MONTHLY;BYDAY=XX", /BYDAY/],
    ["RRULE:FREQ=DAILY;INTERVAL=0", /INTERVAL/],
    ["RRULE:FREQ=YEARLY;BYDAY=20MO", /of a kind/],
    // The time on another clock, a length of its own, and a day without a time.
    ["RDATE:20261209T080000Z", /an added day of a kind/],
    ["RDATE;VALUE=PERIOD:20261209T080000/PT3H", /an added day of a kind/],
    ["RDATE;VALUE=DATE:20261209", /an added day of a kind/],
  ];
  for (const [line, reason] of cases) {
    const { unread } = readCalendar(
      file(event("a@x", "Odd", "20261207T090000", "20261207T100000", line)),
      ZONE,
    );
    assert.equal(unread[0]?.title, "Odd");
    assert.match(unread[0].reason, reason);
  }
  for (const [start, end, reason] of [
    ["20260230T090000", "20260230T100000", /does not exist/],
    ["20261207T100000", "20261207T090000", /ends before/],
    ["20251207", "20271207", /more than a year/],
  ] as const)
    assert.match(
      readCalendar(file(event("a@x", "Odd", start, end)), ZONE).unread[0]
        ?.reason ?? "",
      reason,
    );
});

test("no calendar keeps the add-on busy", () => {
  const many = (count: number, start: string, rule: string) =>
    Array.from({ length: count }, (_, index) =>
      event(`${index}@x`, "A", start, start, `RRULE:${rule}`),
    );
  // February has no 30th day. The reader does not look for it through all years.
  const never = "FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30;COUNT=2";
  const { series } = readCalendar(
    file(...many(500, "20261201T090000", never)),
    ZONE,
  );
  assert.equal(
    series.flatMap((one) => one.occurrences(["2026-12-01", "2026-12-07"]))
      .length,
    500,
  );
  // The rules count the days of a century, and the last event names 5,000 clock times. Each alone is not too much.
  const rules = many(110, "19300101T090000", "FREQ=DAILY;COUNT=99999");
  const times = daysOf("2010-01-01", "2023-12-31").map(
    (day) => `${day.replaceAll("-", "")}T090000`,
  );
  const last = event(
    "last@x",
    "A",
    "20100101T090000",
    "20100101T100000",
    "RRULE:FREQ=DAILY",
    `EXDATE:${times.join(",")}`,
  );
  assert.throws(
    () => starts(file(...rules, last), "2026-12-07", "2026-12-13"),
    { message: "It has more events than the add-on can read." },
  );
});

test("half a file is no calendar", () => {
  const whole = file(event("a@x", "A", "20261207", "20261208"));
  const lines = whole.trimEnd().split("\r\n");
  for (let length = 0; length < lines.length; length++)
    assert.throws(
      () => readCalendar(lines.slice(0, length).join("\r\n"), ZONE),
      CalendarProblem,
    );
  assert.throws(
    () => readCalendar(whole.replace("END:VEVENT", "END:VTODO"), ZONE),
    CalendarProblem,
  );
  assert.equal(readCalendar(whole, ZONE).series.length, 1);
});
