import { clockHourIn } from "@apet97/clockify-addon-sdk/define";
import { dayIn, startOfDayIn } from "@apet97/clockify115-sdk/dates";
import type { ClockifyApi } from "@apet97/clockify115-sdk/requests";
import { weekdayOf, type Weekday } from "./days.js";

const NOON = 12;
const WHOLE_DAY = 86_400_000;

type Holiday = ClockifyApi.HolidayDto;
type TimeOff = ClockifyApi.TimeOffRequestFullV1Dto;

/** What Clockify says about the days off of everybody. */
export interface Absences {
  /** The approved requests of each person. A pending one is no day off yet. */
  readonly timeOff: ReadonlyMap<string, readonly TimeOff[]>;
  readonly holidays: readonly Holiday[];
  /** The members of each user group. */
  readonly groups: ReadonlyMap<string, readonly string[]>;
}

/** When a person works. */
export interface Schedule {
  readonly id: string;
  readonly timeZone: string;
  readonly weekStart: Weekday;
  readonly workingDays: readonly Weekday[];
  /** The length of a working day in milliseconds. */
  readonly capacity: number;
}

/** The hours that a request takes on a day, in milliseconds since midnight on the person's clock. */
function hoursOn(
  day: string,
  timeZone: string,
  { timeUnit, timeOffPeriod }: TimeOff,
): (readonly [from: number, to: number])[] {
  const { period, halfDay, halfDayHours } = timeOffPeriod ?? {};
  const hours = halfDay ? halfDayHours : period;
  const start = Date.parse(hours?.start ?? "");
  const end = Date.parse(hours?.end ?? "");
  // Without both instants nobody knows what the request takes.
  if (!(start <= end)) return [];
  if (halfDay || timeUnit === "HOURS") {
    // Over several days these are the same hours on each of them.
    const first = dayIn(start, timeZone);
    const last = dayIn(end, timeZone);
    const clock = (at: number, on: string) =>
      at - Date.parse(startOfDayIn(on, timeZone));
    return first <= day && day <= last
      ? [[clock(start, first), clock(end, last)]]
      : [];
  }
  // Whole days run from midnight to 23:59:59 in the zone that the person had then. After a move to another zone, noon
  // still lies in the right day.
  const noon = Date.parse(clockHourIn(day, NOON, timeZone));
  return start <= noon && noon <= end ? [[0, WHOLE_DAY]] : [];
}

/** Whether approved requests take a person's whole working day. */
function isOff(
  requests: readonly TimeOff[],
  day: string,
  { timeZone, capacity }: Schedule,
): boolean {
  const hours = requests
    .flatMap((request) => hoursOn(day, timeZone, request))
    .sort(([a], [b]) => a - b);
  let [off, until] = [0, 0];
  // Clockify takes a second request for the same hours. They count once.
  for (const [from, to] of hours) {
    off += Math.max(0, to - Math.max(from, until));
    until = Math.max(until, to);
  }
  return hours.length > 0 && off >= capacity;
}

/** The same date in another year. Clockify counts a yearly 29 February on 28 February when the year has none. */
const inYear = (date: string, year: number) =>
  date.endsWith("-02-29") && new Date(Date.UTC(year, 1, 29)).getUTCMonth() !== 1
    ? `${year}-02-28`
    : `${year}${date.slice(4)}`;

/** Whether a holiday covers a day. Its dates are plain days, so no time zone changes them. */
function covers({ datePeriod, occursAnnually }: Holiday, day: string): boolean {
  const { startDate: start, endDate: end = start } = datePeriod ?? {};
  if (!start || !end) return false;
  if (!occursAnnually) return start <= day && day <= end;
  // Clockify lists a yearly holiday with its first dates, and it counts in each year. One over New Year began last year.
  const years = Number(end.slice(0, 4)) - Number(start.slice(0, 4));
  const year = Number(day.slice(0, 4));
  return [year - 1, year].some(
    (from) => inYear(start, from) <= day && day <= inYear(end, from + years),
  );
}

/** Why a person does not work on a day, or undefined for a working day. */
export function dayOff(
  day: string,
  person: Schedule,
  { timeOff, holidays, groups }: Absences,
): string | undefined {
  if (isOff(timeOff.get(person.id) ?? [], day, person)) return "Time off";
  const holiday = holidays.find(
    (one) =>
      covers(one, day) &&
      (one.everyoneIncludingNew ||
        one.userIds?.includes(person.id) ||
        one.userGroupIds?.some((id) => groups.get(id)?.includes(person.id))),
  );
  if (holiday) return `Holiday: ${holiday.name}`;
  if (!person.workingDays.includes(weekdayOf(day))) return "Day without work";
}
