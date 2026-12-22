import assert from "node:assert/strict";
import { test } from "node:test";
import { emulatorSettings } from "@apet97/clockify115-testkit/emulator";
import {
  calendarOf,
  counted,
  pace,
  roundingNote,
  standing,
  type Calendar,
  type Retainer,
} from "../src/lib/periods.js";

const weekdays: Calendar = {
  weekStart: 0,
  workingDays: [1, 2, 3, 4, 5],
  rounding: { kind: "off" },
};
const retainer = (change: Partial<Retainer> = {}): Retainer => ({
  period: { kind: "month" },
  startDay: "2026-11-15",
  timeZone: "America/New_York",
  rollover: "carry",
  ...change,
});
const at = (iso: string) => Date.parse(iso);

test("the workspace settings give the week start, the working days and the report rounding", () => {
  const recorded = emulatorSettings();
  assert.deepEqual(calendarOf(recorded), {
    weekStart: 0,
    workingDays: [1, 2, 3, 4, 5],
    rounding: { kind: "off" },
  });
  assert.deepEqual(
    calendarOf({ ...recorded, timeRoundingInReports: true }).rounding,
    { kind: "on", mode: "nearest", step: 900 },
  );
  assert.deepEqual(
    calendarOf({
      ...recorded,
      timeRoundingInReports: true,
      round: { round: "Round up to", minutes: "15" },
    }).rounding,
    { kind: "on", mode: "up", step: 900 },
  );
  assert.deepEqual(
    calendarOf({
      ...recorded,
      timeRoundingInReports: true,
      round: { round: "Round sideways", minutes: "15" },
    }).rounding,
    { kind: "unknown", setting: "Round sideways 15" },
  );
  assert.equal(
    calendarOf({}).weekStart,
    1,
    "Clockify starts weeks on Monday by default.",
  );
});

test("the page says when the hours are rounded and the amounts are not", () => {
  assert.equal(roundingNote({ kind: "off" }), undefined);
  assert.equal(
    roundingNote({ kind: "on", mode: "up", step: 900 }),
    "The workspace rounds the time in reports. The hours here are rounded too. The amounts are not.",
  );
  assert.equal(
    roundingNote({ kind: "unknown", setting: "Round to x 7" }),
    'Unknown rounding setting "Round to x 7": entries count unrounded.',
  );
});

test("a finished entry counts with the report rounding and a running timer counts until now", () => {
  const up: Calendar["rounding"] = { kind: "on", mode: "up", step: 900 };
  const finished = { startedAt: 0, endedAt: 61_000 };
  assert.equal(counted(finished, up, 0), 900);
  assert.equal(counted(finished, { kind: "off" }, 0), 61);
  assert.equal(counted(finished, { kind: "unknown", setting: "x" }, 0), 61);
  assert.equal(counted({ startedAt: 0, endedAt: null }, up, 61_000), 61);
});

test("a month period starts at local midnight and the first one starts on the start day", () => {
  const now = at("2026-12-10T17:00:00Z");
  const result = standing(retainer(), weekdays, now);
  assert.equal(result.kind, "active");
  assert.deepEqual(result.current, {
    firstDay: "2026-12-01",
    endDay: "2027-01-01",
    timeZone: "America/New_York",
    start: at("2026-12-01T05:00:00Z"),
    end: at("2027-01-01T05:00:00Z"),
  });
  assert.equal(result.previous?.firstDay, "2026-11-15");
  assert.equal(result.previous.endDay, "2026-12-01");
  const none = standing(retainer({ rollover: "none" }), weekdays, now);
  assert.equal(none.kind === "active" ? none.previous : "upcoming", undefined);
});

test("the period follows the local day, not the UTC day", () => {
  const result = standing(retainer(), weekdays, at("2026-12-01T03:00:00Z"));
  assert.equal(
    result.kind === "active" && result.current.firstDay,
    "2026-11-15",
  );
});

test("a retainer is upcoming before its start day", () => {
  assert.deepEqual(standing(retainer(), weekdays, at("2026-11-14T12:00:00Z")), {
    kind: "upcoming",
    startDay: "2026-11-15",
  });
});

test("a week period starts on the workspace week start", () => {
  const sunday = standing(
    retainer({ period: { kind: "week" }, startDay: "2026-01-01" }),
    weekdays,
    at("2026-12-10T17:00:00Z"),
  );
  assert.equal(
    sunday.kind === "active" && sunday.current.firstDay,
    "2026-12-06",
  );
  const monday = standing(
    retainer({ period: { kind: "week" }, startDay: "2026-01-01" }),
    { ...weekdays, weekStart: 1 },
    at("2026-12-10T17:00:00Z"),
  );
  assert.equal(monday.kind === "active" && monday.current.endDay, "2026-12-14");
});

test("a custom period repeats every given number of days from the start day", () => {
  const result = standing(
    retainer({ period: { kind: "days", days: 14 }, startDay: "2026-12-01" }),
    weekdays,
    at("2026-12-20T17:00:00Z"),
  );
  assert.equal(result.kind, "active");
  assert.equal(result.current.firstDay, "2026-12-15");
  assert.equal(result.current.endDay, "2026-12-29");
  assert.equal(result.previous?.firstDay, "2026-12-01");
});

test("pace compares use with the working time that has passed and projects an overrun day", () => {
  const week = standing(
    retainer({ period: { kind: "week" }, startDay: "2026-01-01" }),
    weekdays,
    at("2026-12-09T17:00:00Z"),
  );
  assert.equal(week.kind, "active");
  const hours = 3_600;
  const result = pace(
    week.current,
    weekdays,
    40 * hours,
    25 * hours,
    at("2026-12-09T17:00:00Z"),
  );
  assert.equal(result.expected, 20 * hours);
  assert.equal(result.projected, 50 * hours);
  assert.deepEqual(result.overrun, { kind: "projected", day: "2026-12-10" });
  assert.deepEqual(
    pace(
      week.current,
      weekdays,
      40 * hours,
      10 * hours,
      at("2026-12-09T17:00:00Z"),
    ).overrun,
    { kind: "none" },
  );
  for (const used of [40 * hours, 41 * hours])
    assert.deepEqual(
      pace(week.current, weekdays, 40 * hours, used, at("2026-12-09T17:00:00Z"))
        .overrun,
      { kind: "reached" },
    );
});

test("pace leaves out the first day after the period, also when it is a working day", () => {
  const week = standing(
    retainer({ period: { kind: "week" }, startDay: "2026-01-01" }),
    { ...weekdays, weekStart: 1 },
    at("2026-12-09T17:00:00Z"),
  );
  assert.equal(week.kind, "active");
  assert.equal(week.current.endDay, "2026-12-14");
  const hours = 3_600;
  const result = pace(
    week.current,
    weekdays,
    40 * hours,
    20 * hours,
    at("2026-12-09T17:00:00Z"),
  );
  assert.equal(result.expected, 20 * hours);
  assert.equal(result.projected, 40 * hours);
});
