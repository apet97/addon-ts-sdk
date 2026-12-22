import { describe, expect, it } from "vitest";
import { dayOff, type HolidayRow, type TimeOffRow } from "../src/define";

const MONDAY = "2026-12-21";
const ana = {
  id: "ana",
  timeZone: "Europe/Belgrade",
  workingDays: ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY"],
  workCapacity: "PT8H",
};
type Fields = Partial<TimeOffRow> & Partial<NonNullable<TimeOffRow["timeOffPeriod"]>>;
const request = (
  start: string,
  end: string,
  { halfDay, halfDayHours, ...fields }: Fields = {},
): TimeOffRow => ({
  userId: "ana",
  status: { statusType: "APPROVED" },
  timeUnit: "DAYS",
  timeOffPeriod: {
    period: { start, end },
    ...(halfDay === undefined ? {} : { halfDay }),
    ...(halfDayHours === undefined ? {} : { halfDayHours }),
  },
  ...fields,
});
// Monday in Belgrade.
const [START, END] = ["2026-12-20T23:00:00Z", "2026-12-21T22:59:59Z"];
/** Clockify gives the whole day as the period of a half day, and the hours beside it. */
const half = (from: string, to: string) =>
  request(START, END, {
    halfDay: true,
    halfDayHours: { start: `${MONDAY}T${from}:00Z`, end: `${MONDAY}T${to}:00Z` },
  });
const hours = (from: string, to: string) =>
  request(`${MONDAY}T${from}:00Z`, `${MONDAY}T${to}:00Z`, { timeUnit: "HOURS" });
const why = (timeOff: readonly TimeOffRow[], day = MONDAY, person = ana) =>
  dayOff(day, person, { timeOff, holidays: [] });
const OFF = { kind: "timeOff" };

describe("dayOff", () => {
  it("takes half a day for no day off, although its period is the whole day", () => {
    expect(why([half("08:00", "12:00")])).toBeUndefined();
    expect(why([half("08:00", "12:00"), half("12:00", "16:00")])).toEqual(OFF);
    expect(why([half("08:00", "12:00")], MONDAY, { ...ana, workCapacity: "PT4H" })).toEqual(OFF);
  });

  it("counts the same hours in two requests once", () => {
    expect(why([half("08:00", "12:00"), half("08:00", "12:00")])).toBeUndefined();
    expect(why([hours("08:00", "13:00"), hours("09:00", "14:00")])).toBeUndefined();
    expect(
      why([hours("08:00", "14:00"), hours("09:00", "10:00"), hours("14:00", "16:00")]),
    ).toEqual(OFF);
  });

  it("takes two requests for the same whole day for a day off", () => {
    expect(why([request(START, END)])).toEqual(OFF);
    expect(why([request(START, END), request(START, END)])).toEqual(OFF);
    expect(why([request(START, END), half("08:00", "12:00")])).toEqual(OFF);
  });

  it("counts only approved requests of this person", () => {
    for (const statusType of ["PENDING", "REJECTED", "WITHDRAWN"])
      expect(why([request(START, END, { status: { statusType } })]), statusType).toBeUndefined();
    expect(why([request(START, END, { userId: "ben" })])).toBeUndefined();
    // Without a status nobody knows whether somebody approved it.
    expect(why([request(START, END, { status: {} })])).toBeUndefined();
  });

  it("reads days in the person's time zone, also after a move to another one", () => {
    expect(why([request("2026-12-21T23:00:00Z", "2026-12-22T22:59:59Z")])).toBeUndefined();
    // Booked in Kolkata before a move to Belgrade: Monday, and Tuesday, which begins at 19:30 on Monday now.
    expect(why([request("2026-12-20T18:30:00Z", "2026-12-21T18:29:59Z")])).toEqual(OFF);
    expect(why([request("2026-12-21T18:30:00Z", "2026-12-22T18:29:59Z")])).toBeUndefined();
    // From 0:00 to 8:00 on the person's clock begins on Sunday in UTC.
    expect(why([request(START, `${MONDAY}T07:00:00Z`, { timeUnit: "HOURS" })])).toEqual(OFF);
    // Hours over two days are the same hours on each of them.
    const both = request("2026-12-21T08:00:00Z", "2026-12-22T16:00:00Z", { timeUnit: "HOURS" });
    expect(why([both], "2026-12-22")).toEqual(OFF);
    expect(why([both], "2026-12-23")).toBeUndefined();
  });

  it("does not take a request that it cannot read for a day off", () => {
    expect(why([request(START, "")])).toBeUndefined();
    expect(why([request("", END, { timeUnit: "HOURS" })])).toBeUndefined();
    expect(why([request(START, END, { halfDay: true, halfDayHours: null })])).toBeUndefined();
  });

  it("knows the days of the week on which the person works", () => {
    expect(why([], "2026-12-20")).toEqual({ kind: "notWorkingDay" });
    expect(why([])).toBeUndefined();
    expect(why([], MONDAY, { ...ana, workingDays: ["TUESDAY"] })).toEqual({
      kind: "notWorkingDay",
    });
  });

  it("counts a holiday on its dates, each year when it is yearly, and for the people it names", () => {
    const yearly = { occursAnnually: true };
    const everyone = { everyoneIncludingNew: true };
    const holiday = (startDate: string, endDate: string, fields: HolidayRow = everyone) => ({
      name: "Rest",
      datePeriod: { startDate, endDate },
      ...fields,
    });
    for (const [day, expected, item] of [
      ["2026-12-22", true, holiday("2026-12-21", "2026-12-22")],
      ["2026-12-23", false, holiday("2026-12-21", "2026-12-22")],
      ["2026-12-21", true, holiday("2020-12-21", "2020-12-21", { ...everyone, ...yearly })],
      ["2026-12-21", false, holiday("2020-12-21", "2020-12-21")],
      ["2027-01-01", true, holiday("2020-12-31", "2021-01-02", { ...everyone, ...yearly })],
      ["2026-12-31", true, holiday("2020-12-31", "2021-01-02", { ...everyone, ...yearly })],
      ["2028-02-28", false, holiday("2024-02-29", "2024-02-29", { ...everyone, ...yearly })],
      ["2029-02-28", true, holiday("2024-02-29", "2024-02-29", { ...everyone, ...yearly })],
      [MONDAY, true, holiday(MONDAY, MONDAY, { userIds: ["ana"] })],
      [MONDAY, false, holiday(MONDAY, MONDAY, { userIds: ["ben"] })],
      [MONDAY, true, holiday(MONDAY, MONDAY, { userGroupIds: ["team"] })],
      [MONDAY, false, holiday(MONDAY, MONDAY, { userGroupIds: ["other"] })],
    ] as const) {
      const groups = [
        { id: "team", userIds: ["ana"] },
        { id: "other", userIds: ["ben"] },
      ];
      const person = { ...ana, workingDays: [...ana.workingDays, "SATURDAY", "SUNDAY"] };
      expect(dayOff(day, person, { timeOff: [], holidays: [item], groups }), day).toEqual(
        expected ? { kind: "holiday", name: "Rest" } : undefined,
      );
    }
  });

  it("refuses a day and a working time that it cannot read", () => {
    expect(() => why([], "21.12.2026")).toThrow(RangeError);
    for (const workCapacity of ["", "8", "PT", "P1D"])
      expect(() => why([], MONDAY, { ...ana, workCapacity }), workCapacity).toThrow(RangeError);
    expect(why([hours("08:00", "15:30")], MONDAY, { ...ana, workCapacity: "PT7H30M" })).toEqual(
      OFF,
    );
  });
});
