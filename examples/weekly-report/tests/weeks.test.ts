import assert from "node:assert/strict";
import { test } from "node:test";
import { dueWeek, weekStartOf, type Schedule } from "../src/lib/weeks.js";

const tokyo: Schedule = {
  weekStart: "SUNDAY",
  day: "MONDAY",
  hour: 9,
  timeZone: "Asia/Tokyo",
};

test("the due week starts on the week start day in the time zone of the schedule", () => {
  assert.deepEqual(dueWeek(tokyo, Date.parse("2026-12-14T01:00:00Z")), {
    firstDay: "2026-12-06",
    lastDay: "2026-12-12",
    timeZone: "Asia/Tokyo",
    start: "2026-12-05T15:00:00.000Z",
    end: "2026-12-12T15:00:00.000Z",
  });
});

test("a week is due from its send hour on, and the week before is due until then", () => {
  const before = dueWeek(tokyo, Date.parse("2026-12-13T23:59:59Z"));
  assert.equal(before.firstDay, "2026-11-29");
  const at = dueWeek(tokyo, Date.parse("2026-12-14T00:00:00Z"));
  assert.equal(at.firstDay, "2026-12-06");
});

test("a send day earlier in the week than the week start sends the next week", () => {
  const sunday: Schedule = {
    weekStart: "MONDAY",
    day: "SUNDAY",
    hour: 18,
    timeZone: "UTC",
  };
  assert.equal(
    dueWeek(sunday, Date.parse("2026-12-19T12:00:00Z")).firstDay,
    "2026-11-30",
  );
  assert.equal(
    dueWeek(sunday, Date.parse("2026-12-20T18:00:00Z")).firstDay,
    "2026-12-07",
  );
});

test("the send hour is local time on a day when the clocks change", () => {
  const newYork: Schedule = {
    weekStart: "SUNDAY",
    day: "SUNDAY",
    hour: 2,
    timeZone: "America/New_York",
  };
  assert.equal(
    dueWeek(newYork, Date.parse("2027-03-14T06:59:59Z")).firstDay,
    "2027-02-28",
  );
  assert.deepEqual(dueWeek(newYork, Date.parse("2027-03-14T07:00:00Z")), {
    firstDay: "2027-03-07",
    lastDay: "2027-03-13",
    timeZone: "America/New_York",
    start: "2027-03-07T05:00:00.000Z",
    end: "2027-03-14T05:00:00.000Z",
  });
});

test("the week start comes from the workspace settings, and Monday is the default", () => {
  assert.equal(weekStartOf({ weekStart: "SUNDAY" }), "SUNDAY");
  assert.equal(weekStartOf({}), "MONDAY");
  assert.equal(weekStartOf(undefined), "MONDAY");
  assert.throws(() => weekStartOf({ weekStart: "SOMEDAY" }), TypeError);
});
