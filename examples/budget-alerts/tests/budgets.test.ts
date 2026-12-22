import assert from "node:assert/strict";
import { test } from "node:test";
import {
  budgetsOf,
  LIFETIME_FIRST_DAY,
  periodOf,
  thresholdsOf,
  type Budget,
} from "../src/lib/budgets.js";

const at = (iso: string) => Date.parse(iso);
const reset = (
  value: Pick<Budget, "reset" | "resetMonth" | "resetDay" | "resetHour">,
) => value;

test("thresholds are sorted whole percentages without repeats", () => {
  assert.deepEqual(thresholdsOf("80, 50,100 ,50"), [50, 80, 100]);
  assert.deepEqual(thresholdsOf("1000"), [1000]);
  for (const text of [
    "",
    "0",
    "1001",
    "50.5",
    "fifty",
    "50,,80",
    Array.from({ length: 11 }, (_, n) => n + 1).join(","),
  ])
    assert.ok("invalid" in thresholdsOf(text), text);
});

test("a budget period runs from the last reset at or before now to the next one, in the period time zone", () => {
  const monday = reset({
    reset: "week",
    resetMonth: 1,
    resetDay: 1,
    resetHour: 0,
  });
  assert.deepEqual(periodOf(monday, "UTC", at("2026-12-16T12:00:00Z")), {
    firstDay: "2026-12-14",
    nextDay: "2026-12-21",
    hour: 0,
    start: at("2026-12-14T00:00:00Z"),
    end: at("2026-12-21T00:00:00Z"),
  });
  const mondayAfternoon = { ...monday, resetHour: 13 };
  assert.equal(
    periodOf(mondayAfternoon, "UTC", at("2026-12-14T12:59:59Z")).firstDay,
    "2026-12-07",
    "Before the reset hour, the previous week is current.",
  );
  assert.equal(
    periodOf(mondayAfternoon, "UTC", at("2026-12-14T13:00:00Z")).start,
    at("2026-12-14T13:00:00Z"),
  );
  const thirtyFirst = reset({
    reset: "month",
    resetMonth: 1,
    resetDay: 31,
    resetHour: 0,
  });
  assert.equal(
    periodOf(thirtyFirst, "UTC", at("2026-03-01T00:00:00Z")).firstDay,
    "2026-02-28",
    "A reset day past the end of a month falls on its last day.",
  );
  assert.equal(
    periodOf(thirtyFirst, "UTC", at("2026-02-27T00:00:00Z")).firstDay,
    "2026-01-31",
  );
  const first = { ...thirtyFirst, resetDay: 1 };
  assert.deepEqual(
    periodOf(first, "Europe/Berlin", at("2025-12-31T23:30:00Z")),
    {
      firstDay: "2026-01-01",
      nextDay: "2026-02-01",
      hour: 0,
      start: at("2025-12-31T23:00:00Z"),
      end: at("2026-01-31T23:00:00Z"),
    },
    "Local midnight in Berlin is 23:00 UTC.",
  );
  assert.equal(
    periodOf(first, "America/New_York", at("2026-11-01T12:00:00Z")).start,
    at("2026-11-01T04:00:00Z"),
    "The period starts at local midnight on the day daylight saving time ends.",
  );
  assert.equal(
    periodOf(
      { ...first, resetHour: 9 },
      "America/New_York",
      at("2026-11-02T12:00:00Z"),
    ).start,
    at("2026-11-01T14:00:00Z"),
    "The reset hour is a time on the clock, also on a day of 25 hours.",
  );
  assert.equal(
    periodOf(
      { ...first, resetDay: 8, resetHour: 2 },
      "America/New_York",
      at("2026-03-09T12:00:00Z"),
    ).start,
    at("2026-03-08T07:00:00Z"),
    "A reset hour that the clock skips falls on the change.",
  );
  const april = reset({
    reset: "year",
    resetMonth: 4,
    resetDay: 1,
    resetHour: 6,
  });
  assert.equal(
    periodOf(april, "UTC", at("2026-03-15T00:00:00Z")).firstDay,
    "2025-04-01",
  );
  assert.equal(
    periodOf(april, "UTC", at("2026-04-01T06:00:00Z")).start,
    at("2026-04-01T06:00:00Z"),
  );
  assert.deepEqual(
    periodOf({ ...april, reset: "none" }, "UTC", at("2026-03-15T00:00:00Z")),
    {
      firstDay: LIFETIME_FIRST_DAY,
      nextDay: null,
      hour: 0,
      start: at(`${LIFETIME_FIRST_DAY}T00:00:00Z`),
      end: null,
    },
  );
  assert.equal(
    periodOf(
      { ...april, reset: "none" },
      "America/New_York",
      at("2026-03-15T00:00:00Z"),
    ).start,
    at(`${LIFETIME_FIRST_DAY}T05:00:00Z`),
    "A budget without a reset starts at local midnight as well.",
  );
  // Whatever the reset and the zone, each period begins where the one before it ends.
  for (const budget of [mondayAfternoon, thirtyFirst, april])
    for (const zone of ["America/New_York", "Europe/Berlin", "Asia/Tokyo"]) {
      let { start, end } = periodOf(budget, zone, at("2025-10-01T00:00:00Z"));
      for (let count = 0; count < 60; count++) {
        assert.ok(end !== null && end > start);
        assert.equal(periodOf(budget, zone, end - 1).start, start);
        const next = periodOf(budget, zone, end);
        assert.equal(next.start, end, `${budget.reset} in ${zone}`);
        ({ start, end } = next);
      }
    }
});

test("budgets come from active manual estimates of unarchived projects", () => {
  const found = budgetsOf(
    [
      {
        id: "p1",
        name: "Site",
        archived: false,
        timeEstimate: {
          active: true,
          estimate: "PT10H30M",
          includeNonBillable: false,
          resetOption: "MONTHLY",
          type: "MANUAL",
        },
        budgetEstimate: {
          active: true,
          estimate: 100_000,
          includeExpenses: true,
          resetOption: "WEEKLY",
          type: "MANUAL",
        },
        estimateReset: { interval: "MONTHLY", dayOfMonth: 15, hour: 6 },
      },
      {
        id: "p2",
        name: "",
        archived: false,
        timeEstimate: {
          active: true,
          estimate: "PT5H",
          includeNonBillable: true,
          resetOption: "WEEKLY",
          type: "MANUAL",
        },
        estimateReset: { interval: "WEEKLY", dayOfWeek: "FRIDAY", hour: 25 },
      },
      {
        id: "auto",
        name: "Summed from tasks",
        archived: false,
        timeEstimate: { active: true, estimate: "PT5H", type: "AUTO" },
      },
      {
        id: "inactive",
        name: "Inactive",
        archived: false,
        timeEstimate: { active: false, estimate: "PT5H", type: "MANUAL" },
        budgetEstimate: { active: false, estimate: 500, type: "MANUAL" },
      },
      {
        id: "archived",
        name: "Archived",
        archived: true,
        timeEstimate: { active: true, estimate: "PT5H", type: "MANUAL" },
      },
      {
        id: "zero",
        name: "Zero",
        archived: false,
        timeEstimate: { active: true, estimate: "PT0S", type: "MANUAL" },
        budgetEstimate: { active: true, estimate: 10.5, type: "MANUAL" },
      },
      {
        id: "unset",
        name: "Active without an amount, as Clockify sends it",
        archived: false,
        timeEstimate: {
          active: false,
          estimate: "PT0S",
          includeNonBillable: true,
          resetOption: null,
          type: "AUTO",
        },
        budgetEstimate: {
          active: true,
          estimate: null,
          includeExpenses: false,
          resetOption: null,
          type: "MANUAL",
        },
      },
    ],
    "SUNDAY",
  );
  assert.deepEqual(found, [
    {
      projectId: "p1",
      projectName: "Site",
      unit: "time",
      amount: 37_800,
      billableOnly: true,
      expenses: false,
      reset: "month",
      resetMonth: 1,
      resetDay: 15,
      resetHour: 6,
    },
    {
      projectId: "p1",
      projectName: "Site",
      unit: "money",
      amount: 100_000,
      billableOnly: false,
      expenses: true,
      reset: "week",
      resetMonth: 1,
      resetDay: 0,
      resetHour: 0,
    },
    {
      projectId: "p2",
      projectName: "p2",
      unit: "time",
      amount: 18_000,
      billableOnly: false,
      expenses: false,
      reset: "week",
      resetMonth: 1,
      resetDay: 5,
      resetHour: 0,
    },
  ]);
  const [, weekly] = found;
  assert.ok(weekly);
  assert.equal(
    periodOf(weekly, "UTC", at("2026-12-16T12:00:00Z")).firstDay,
    "2026-12-13",
    "A weekly reset without its own weekday starts on the workspace's first day of the week.",
  );
});
