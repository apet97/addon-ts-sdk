import assert from "node:assert/strict";
import { test } from "node:test";
import { reasonOff } from "../src/lib/absence.js";
import {
  isDayUnderWay,
  isUnderWay,
  lastWeek,
  morningOf,
  reminderDays,
} from "../src/lib/days.js";

/** Each row is a week for which Clockify made an approval request, and a Monday on which this week was the last one. */
for (const [day, timeZone, weekStart, start, end] of [
  [
    "2016-08-15",
    "Europe/Belgrade",
    "WEDNESDAY",
    "2016-08-02T22:00:00Z",
    "2016-08-09T21:59:59Z",
  ],
  [
    "2016-11-07",
    "Europe/Belgrade",
    "WEDNESDAY",
    "2016-10-25T22:00:00Z",
    "2016-11-01T22:59:59Z",
  ],
  [
    "2016-11-28",
    "Europe/Belgrade",
    "WEDNESDAY",
    "2016-11-15T23:00:00Z",
    "2016-11-22T22:59:59Z",
  ],
  [
    "2016-11-21",
    "Etc/UTC",
    "MONDAY",
    "2016-11-14T00:00:00Z",
    "2016-11-20T23:59:59Z",
  ],
] as const)
  test(`on ${day} the last week from ${weekStart} in ${timeZone} is the recorded one`, () => {
    const week = lastWeek(day, { timeZone, weekStart });
    assert.equal(Date.parse(week.start), Date.parse(start));
    // Clockify names the last second of the week.
    assert.ok(
      Math.abs(Date.parse(week.end) - Date.parse(end)) <= 1000,
      week.end,
    );
  });

test("a morning is 9:00 to 12:00 on the person's clock, and the week begins with the first Monday on earth", () => {
  const iso = ({ start, end }: ReturnType<typeof morningOf>) =>
    [start, end].map((at) => new Date(at).toISOString());
  assert.deepEqual(iso(morningOf("2026-03-30", "Europe/Belgrade")), [
    "2026-03-30T07:00:00.000Z",
    "2026-03-30T10:00:00.000Z",
  ]);
  const nine = Date.parse("2026-03-30T07:00:00Z");
  const morning = morningOf("2026-03-30", "Europe/Belgrade");
  assert.equal(isUnderWay(morning, nine - 1, nine - 1), false);
  assert.equal(isUnderWay(morning, nine - 1, nine), true);
  const last = Date.parse("2026-12-20T09:59:59Z");
  assert.equal(reminderDays(last).monday, "2026-12-14");
  assert.equal(reminderDays(last + 1000).monday, "2026-12-21");
  assert.equal(isDayUnderWay("2026-12-21", last, last), false);
  assert.equal(isDayUnderWay("2026-12-21", last, last + 1000), true);
  // The day counts until the job has looked once after the last morning on earth.
  const later = Date.parse("2026-12-22T06:00:00Z");
  for (const [lookedAt, expected] of [
    ["2026-12-21T23:59:59Z", true],
    ["2026-12-22T00:00:00Z", false],
  ] as const)
    assert.equal(
      isDayUnderWay("2026-12-21", Date.parse(lookedAt), later),
      expected,
    );
});

test("the tab says in words why a person is off", () => {
  const ana = {
    id: "ana",
    timeZone: "Europe/Belgrade",
    workingDays: ["MONDAY"],
    workCapacity: "PT8H",
  };
  const timeOff = {
    userId: "ana",
    status: { statusType: "APPROVED" },
    timeUnit: "DAYS",
    timeOffPeriod: {
      period: { start: "2026-12-20T23:00:00Z", end: "2026-12-21T22:59:59Z" },
    },
  };
  const rest = {
    name: "Rest",
    datePeriod: { startDate: "2026-12-21", endDate: "2026-12-21" },
    everyoneIncludingNew: true,
  };
  for (const [expected, day, daysOff] of [
    [undefined, "2026-12-21", { timeOff: [], holidays: [] }],
    ["Time off", "2026-12-21", { timeOff: [timeOff], holidays: [rest] }],
    ["Holiday: Rest", "2026-12-21", { timeOff: [], holidays: [rest] }],
    ["Day without work", "2026-12-22", { timeOff: [], holidays: [rest] }],
  ] as const)
    assert.equal(reasonOff(day, ana, daysOff), expected);
});
