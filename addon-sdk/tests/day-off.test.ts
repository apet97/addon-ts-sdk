import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { dayOff, defineAddon, job, listAll, type HolidayRow, type TimeOffRow } from "../src/define";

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
    // Monday in Auckland ends before noon in UTC.
    const auckland = { ...ana, timeZone: "Pacific/Auckland" };
    const there = [request("2026-12-20T11:00:00Z", "2026-12-21T10:59:59Z")];
    expect(why(there, MONDAY, auckland)).toEqual(OFF);
    expect(why(there, "2026-12-20", { ...auckland, workingDays: ["SUNDAY"] })).toBeUndefined();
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

  it("counts leave in hours by the clock when it starts or ends on the day of a clock change", () => {
    const days = (first: string, count: number) =>
      Array.from({ length: count }, (_, index) =>
        new Date(Date.parse(first) + index * 86_400_000).toISOString().slice(0, 10),
      );
    const offOn = (zone: string, start: string, end: string, list: readonly string[]) =>
      list.map(
        (day) =>
          why([request(start, end, { timeUnit: "HOURS" })], day, { ...ana, timeZone: zone })?.kind,
      );
    // 09:00 to 17:00 in Jerusalem from Monday to Friday, when the clocks go forward.
    const jerusalem = ["Asia/Jerusalem", "2027-03-22T07:00:00Z", "2027-03-26T14:00:00Z"] as const;
    expect(offOn(...jerusalem, days("2027-03-22", 5))).toEqual(Array(5).fill("timeOff"));
    // 09:00 to 16:00 in Belgrade from Thursday to Sunday, when they go back. Seven hours are no working day.
    const belgrade = ["Europe/Belgrade", "2026-10-22T07:00:00Z", "2026-10-25T15:00:00Z"] as const;
    expect(offOn(...belgrade, days("2026-10-22", 2))).toEqual([undefined, undefined]);
    // The night before the clocks go forward, in two requests: 22:00 to 23:59 and 0:00 to 6:00.
    const night = [
      request("2027-03-27T21:00:00Z", "2027-03-27T22:59:00Z", { timeUnit: "HOURS" }),
      request("2027-03-27T23:00:00Z", "2027-03-28T04:00:00Z", { timeUnit: "HOURS" }),
    ];
    const always = { ...ana, workingDays: [...ana.workingDays, "SATURDAY", "SUNDAY"] };
    expect(why(night, "2027-03-27", always)).toEqual(OFF);
    expect(why(night, "2027-03-28", always)).toBeUndefined();
  });

  it("counts a night for the day on which it begins", () => {
    // Belgrade is one hour ahead of UTC. Clockify refuses a request that ends earlier in the day than it starts.
    const evening = (day: string, from = "21:00") =>
      request(`${day}T${from}:00Z`, `${day}T22:59:00Z`, { timeUnit: "HOURS" });
    const morning = (before: string, to: string) =>
      request(`${before}T23:00:00Z`, to, { timeUnit: "HOURS" });
    const TUESDAY = "2026-12-22";
    const night = [evening(MONDAY), morning(MONDAY, `${TUESDAY}T05:00:00Z`)];
    expect(why(night)).toEqual(OFF);
    expect(why(night, TUESDAY)).toBeUndefined();
    expect(why(night, "2026-12-18")).toBeUndefined();
    // A late shift until midnight is a day off without a morning.
    expect(why([evening(MONDAY, "15:00")])).toEqual(OFF);
    // One half of it is no night.
    for (const part of night) expect(why([part])).toBeUndefined();
    // A night that is shorter than the person works, and one that ends too early to reach the morning.
    expect(why([evening(MONDAY), morning(MONDAY, `${TUESDAY}T04:00:00Z`)])).toBeUndefined();
    expect(why([hours("20:00", "22:00"), night[1]!])).toBeUndefined();
    // Two nights: the morning after the second one is no day off.
    const two = [...night, evening(TUESDAY), morning(TUESDAY, "2026-12-23T05:00:00Z")];
    expect([MONDAY, TUESDAY, "2026-12-23"].map((day) => why(two, day))).toEqual([
      OFF,
      OFF,
      undefined,
    ]);
    // The whole next day off, as a day or in hours, does not make an evening off longer.
    expect(why([evening(MONDAY), request("2026-12-21T23:00:00Z", "2026-12-22T22:59:59Z")])).toBe(
      undefined,
    );
    expect(why([evening(MONDAY), morning(MONDAY, `${TUESDAY}T11:00:00Z`)])).toBeUndefined();
    // The night of the change to summer time has 23 hours in its day.
    const spring = { ...ana, workingDays: ["SUNDAY"], workCapacity: "PT7H" };
    const long = [
      request("2027-03-28T20:00:00Z", "2027-03-28T21:59:00Z", { timeUnit: "HOURS" }),
      request("2027-03-28T22:00:00Z", "2027-03-29T03:00:00Z", { timeUnit: "HOURS" }),
    ];
    expect(why(long, "2027-03-28", spring)).toEqual(OFF);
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
      expect(
        () => why([hours("08:00", "12:00")], MONDAY, { ...ana, workCapacity }),
        workCapacity,
      ).toThrow(RangeError);
    // Who has no time off on this day works, however long.
    expect(why([], MONDAY, { ...ana, workCapacity: "P1D" })).toBeUndefined();
    expect(why([hours("08:00", "15:30")], MONDAY, { ...ana, workCapacity: "PT7H30M" })).toEqual(
      OFF,
    );
  });
});

/** The call of the page about people, so that the type check of the tests reads it too. */
const reminder = defineAddon({
  key: "day-off",
  name: "Day off",
  baseUrl: "https://day-off.example",
  jobs: {
    remind: job({
      every: "hour",
      concurrency: "one-per-workspace",
      uses: ["workspaces.get", "memberProfiles.get", "holidays.list", "userGroups.list"],
      async run(ctx) {
        const [day, userId, timeZone] = [MONDAY, "ana", "UTC"];
        const timeOff: TimeOffRow[] = [];
        const holidays = await ctx.clockify.holidays.list({});
        const groups = await listAll(ctx.clockify.userGroups.list);
        // The page begins here.
        const workspace = await ctx.clockify.workspaces.get();
        // The SDK does not type all of these settings.
        const settings: { workingDays?: readonly string[]; workCapacity?: string } =
          workspace.workspaceSettings ?? {};
        const profile = await ctx.clockify.memberProfiles.get({ userId });
        const off = dayOff(
          day,
          {
            id: userId,
            timeZone,
            // A person who never chose these has the ones of the workspace.
            workingDays: profile.workingDays ?? settings.workingDays ?? [],
            workCapacity: profile.workCapacity ?? settings.workCapacity ?? "PT8H",
          },
          { timeOff, holidays, groups },
        );
        // The page ends here.
        return { off: off?.kind ?? null };
      },
    }),
  },
});

it("stands on the page about people in a form that compiles", async () => {
  expect(Object.keys(reminder.definition.jobs ?? {})).toEqual(["remind"]);
  const read = (path: string) => readFile(new URL(path, import.meta.url), "utf8");
  const plain = (text: string) => text.replaceAll(/\s+/g, " ").trim();
  const own = /\/\/ The page begins here\.(.*?)\/\/ The page ends here\./s.exec(
    await read("./day-off.test.ts"),
  );
  const page = await read("../../create-clockify-addon/skill/references/people.md");
  expect(plain(page)).toContain(plain(own![1]!));
});
