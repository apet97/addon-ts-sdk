import { clockHourIn } from "@apet97/clockify-addon-sdk/define";
import { dayIn, startOfDayIn } from "@apet97/clockify115-sdk/dates";
import type { ClockifyApi } from "@apet97/clockify115-sdk/requests";
import { weekdayOf, type Weekday } from "./days.js";

const NOON = 12;
/** Thirds of a day add up to a little less than one. */
const WHOLE_DAY = 0.999;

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

/** Which part of a person's working day a request takes. */
function share(
  { timeUnit, timeOffPeriod }: TimeOff,
  day: string,
  person: Schedule,
): number {
  const { timeZone, capacity } = person;
  const start = Date.parse(timeOffPeriod?.period?.start ?? "");
  const end = Date.parse(timeOffPeriod?.period?.end ?? "");
  // Without both instants nobody knows what the request takes.
  if (!(start <= end)) return 0;
  if (timeUnit === "HOURS") {
    // Hours over several days are the same hours on each of them.
    const first = dayIn(start, timeZone);
    const last = dayIn(end, timeZone);
    if (day < first || last < day) return 0;
    const clock = (at: number, on: string) =>
      at - Date.parse(startOfDayIn(on, timeZone));
    return capacity
      ? Math.max(0, clock(end, last) - clock(start, first)) / capacity
      : 1;
  }
  // Days run from midnight to 23:59:59 in the zone that the person had then. After a move to another zone, noon still
  // lies in the right day.
  const noon = Date.parse(clockHourIn(day, NOON, timeZone));
  if (noon < start || end < noon) return 0;
  return timeOffPeriod?.halfDay ? 0.5 : 1;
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
  const taken = (timeOff.get(person.id) ?? []).reduce(
    (sum, request) => sum + share(request, day, person),
    0,
  );
  if (taken >= WHOLE_DAY) return "Time off";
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
