import assert from "node:assert/strict";
import { test } from "node:test";
import { dayOff, type Absences, type Schedule } from "../src/lib/absence.js";
import {
  isDayUnderWay,
  isUnderWay,
  lastWeek,
  morningOf,
  reminderDays,
  type Weekday,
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

const ANA: Schedule = {
  id: "ana",
  timeZone: "Europe/Belgrade",
  weekStart: "MONDAY",
  workingDays: [
    "MONDAY",
    "TUESDAY",
    "WEDNESDAY",
    "THURSDAY",
    "FRIDAY",
  ] satisfies Weekday[],
  capacity: 8 * 3_600_000,
};
const request = (start: string, end: string, fields: object = {}) =>
  ({
    timeUnit: "DAYS",
    timeOffPeriod: { period: { start, end }, ...fields },
    ...fields,
  }) as never;
const holiday = (startDate: string, endDate: string, fields: object = {}) =>
  ({
    name: "Rest",
    datePeriod: { startDate, endDate },
    everyoneIncludingNew: true,
    ...fields,
  }) as never;
const why = (
  day: string,
  absences: { timeOff?: never[]; holidays?: never[] },
  groups: Absences["groups"] = new Map(),
) =>
  dayOff(day, ANA, {
    timeOff: new Map([["ana", absences.timeOff ?? []]]),
    holidays: absences.holidays ?? [],
    groups,
  });

test("a day off is a whole working day of approved time off", () => {
  const MONDAY = "2026-12-21";
  const [start, end] = ["2026-12-20T23:00:00Z", "2026-12-21T22:59:59Z"];
  // The period of a half day is the whole day, and Clockify names the hours beside it.
  const half = (from: string, to: string) =>
    request(start, end, {
      halfDay: true,
      halfDayHours: {
        start: `${MONDAY}T${from}:00Z`,
        end: `${MONDAY}T${to}:00Z`,
      },
    });
  const morning = half("08:00", "12:00");
  const afternoon = half("12:00", "16:00");
  // 9:00 to 13:00 on two days: Clockify keeps the first and the last hour of the whole booking.
  const hours = request("2026-12-21T08:00:00Z", "2026-12-22T12:00:00Z", {
    timeUnit: "HOURS",
  });
  const onMonday = (from: string, to: string) =>
    request(`${MONDAY}T${from}:00Z`, `${MONDAY}T${to}:00Z`, {
      timeUnit: "HOURS",
    });
  for (const [expected, ...timeOff] of [
    [undefined],
    ["Time off", request(start, end)],
    [undefined, morning],
    ["Time off", morning, afternoon],
    [undefined, hours],
    ["Time off", hours, afternoon],
    ["Time off", hours, onMonday("12:00", "16:00")],
    // 0:00 to 8:00 on the person's clock begins on Sunday in UTC.
    ["Time off", request(start, `${MONDAY}T07:00:00Z`, { timeUnit: "HOURS" })],
    // The same time in two requests is no more time off, and no less.
    ["Time off", request(start, end), request(start, end)],
    ["Time off", request(start, end), morning],
    [undefined, morning, morning],
    [undefined, hours, hours],
    [undefined, hours, morning],
    [undefined, onMonday("10:00", "14:00"), hours],
    ["Time off", onMonday("10:00", "14:00"), hours, onMonday("14:00", "16:00")],
    [undefined, request("2026-12-21T23:00:00Z", "2026-12-22T22:59:59Z")],
    // Monday and Tuesday, booked in Kolkata before a move to Belgrade. Tuesday begins at 19:30 on Monday now.
    ["Time off", request("2026-12-20T18:30:00Z", "2026-12-21T18:29:59Z")],
    [undefined, request("2026-12-21T18:30:00Z", "2026-12-22T18:29:59Z")],
    // A record that cannot be read is no day off, and it does not stop the plan of the others.
    [undefined, request(start, "")],
    [undefined, request("", end, { timeUnit: "HOURS" })],
  ] as const)
    assert.equal(why(MONDAY, { timeOff: [...timeOff] as never[] }), expected);
  assert.equal(why("2026-12-20", {}), "Day without work");
  const idle = { ...ANA, capacity: 0 };
  const nothing = { timeOff: new Map(), holidays: [], groups: new Map() };
  assert.equal(dayOff(MONDAY, idle, nothing), undefined);
});

test("a holiday counts on its own dates, each year when it is yearly, and for the people it names", () => {
  const yearly = { occursAnnually: true };
  for (const [day, expected, item] of [
    ["2026-12-21", true, holiday("2026-12-21", "2026-12-22")],
    ["2026-12-23", false, holiday("2026-12-21", "2026-12-22")],
    ["2026-12-21", true, holiday("2020-12-21", "2020-12-21", yearly)],
    ["2026-12-21", false, holiday("2020-12-21", "2020-12-21")],
    ["2027-01-01", true, holiday("2020-12-31", "2021-01-02", yearly)],
    ["2026-12-31", true, holiday("2020-12-31", "2021-01-02", yearly)],
    ["2028-02-29", true, holiday("2024-02-29", "2024-02-29", yearly)],
    ["2028-02-28", false, holiday("2024-02-29", "2024-02-29", yearly)],
    ["2029-02-28", true, holiday("2024-02-29", "2024-02-29", yearly)],
    [
      "2026-12-21",
      true,
      holiday("2026-12-21", "2026-12-21", {
        everyoneIncludingNew: false,
        userGroupIds: ["team"],
      }),
    ],
    [
      "2026-12-21",
      false,
      holiday("2026-12-21", "2026-12-21", {
        everyoneIncludingNew: false,
        userGroupIds: ["other"],
      }),
    ],
  ] as const)
    assert.equal(
      why(day, { holidays: [item] }, new Map([["team", ["ana"]]])),
      expected ? "Holiday: Rest" : undefined,
      day,
    );
});
