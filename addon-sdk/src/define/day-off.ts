import { clockHourIn, dayOf, startOfDayIn } from "./days";
import { isDay } from "./inputs";

const NOON = 12;
const WHOLE_DAY = 86_400_000;
const WEEKDAYS = [
  "SUNDAY",
  "MONDAY",
  "TUESDAY",
  "WEDNESDAY",
  "THURSDAY",
  "FRIDAY",
  "SATURDAY",
] as const;

type Hours = { readonly start?: string; readonly end?: string };

/** A request for time off as `timeOff.list` gives it. */
export interface TimeOffRow {
  readonly userId?: string;
  readonly status?: { readonly statusType?: string };
  readonly timeUnit?: string;
  readonly timeOffPeriod?: {
    readonly period?: Hours;
    readonly halfDay?: boolean;
    readonly halfDayHours?: Hours | null;
  };
}

/** A holiday as `holidays.list` gives it. */
export interface HolidayRow {
  readonly name?: string;
  readonly datePeriod?: { readonly startDate?: string; readonly endDate?: string };
  readonly occursAnnually?: boolean;
  readonly everyoneIncludingNew?: boolean;
  readonly userIds?: readonly string[];
  readonly userGroupIds?: readonly string[];
}

/** What Clockify says about the days off of everybody. */
export interface DaysOff {
  /** The rows of `timeOff.list`, with every status: only an approved request counts. */
  readonly timeOff: readonly TimeOffRow[];
  readonly holidays: readonly HolidayRow[];
  /** The rows of `userGroups.list`. Needed when a holiday has `userGroupIds`. */
  readonly groups?: readonly { readonly id?: string; readonly userIds?: readonly string[] }[];
}

/** When a person works. A profile leaves a field empty when the settings of the workspace count. */
export interface WorkingPerson {
  readonly id: string;
  readonly timeZone: string;
  /** Such as `["MONDAY", "TUESDAY"]`. */
  readonly workingDays: readonly string[];
  /** The length of a working day as Clockify writes it, such as `PT7H30M`. */
  readonly workCapacity: string;
}

/** Why somebody does not work on a day. */
export type DayOff =
  | { readonly kind: "timeOff" }
  | { readonly kind: "holiday"; readonly name: string }
  | { readonly kind: "notWorkingDay" };

function milliseconds(duration: string): number {
  const parts = /^PT(?=\d)(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(duration);
  if (!parts)
    throw new RangeError(`${JSON.stringify(duration)} is not a working time such as PT7H30M`);
  const [hours, minutes, seconds] = parts.slice(1).map((part) => Number(part ?? 0));
  return ((hours! * 60 + minutes!) * 60 + seconds!) * 1000;
}

/** The hours that a request takes on a day, in milliseconds since midnight on the person's clock. */
function hoursOn(
  day: string,
  timeZone: string,
  { timeUnit, timeOffPeriod }: TimeOffRow,
): (readonly [from: number, to: number])[] {
  const { period, halfDay, halfDayHours } = timeOffPeriod ?? {};
  // The period of a half day is the whole day. Its hours stand beside it.
  const hours = halfDay ? halfDayHours : period;
  const start = Date.parse(hours?.start ?? "");
  const end = Date.parse(hours?.end ?? "");
  // Without both instants nobody knows what the request takes.
  if (!(start <= end)) return [];
  if (halfDay || timeUnit === "HOURS") {
    // Over several days these are the same hours on each of them.
    const first = dayOf(start, timeZone);
    const last = dayOf(end, timeZone);
    const clock = (at: number, on: string) => at - Date.parse(startOfDayIn(on, timeZone));
    return first <= day && day <= last ? [[clock(start, first), clock(end, last)]] : [];
  }
  // Whole days run from midnight to 23:59:59 in the zone that the person had then. After a move to another zone, noon
  // still lies in the right day.
  const noon = Date.parse(clockHourIn(day, NOON, timeZone));
  return start <= noon && noon <= end ? [[0, WHOLE_DAY]] : [];
}

/** Whether the requests take the whole working day. The same hours in two requests count once. */
function takesAll(requests: readonly TimeOffRow[], day: string, person: WorkingPerson): boolean {
  const capacity = milliseconds(person.workCapacity);
  const hours = requests
    .flatMap((request) => hoursOn(day, person.timeZone, request))
    .sort(([a], [b]) => a - b);
  let off = 0;
  let until = 0;
  for (const [from, to] of hours) {
    off += Math.max(0, to - Math.max(from, until));
    until = Math.max(until, to);
  }
  return hours.length > 0 && off >= capacity;
}

/** A date in another year. 29 February becomes 28 February in a year without one. */
const inYear = (date: string, year: number) =>
  date.endsWith("-02-29") && new Date(Date.UTC(year, 1, 29)).getUTCMonth() !== 1
    ? `${year}-02-28`
    : `${year}${date.slice(4)}`;

/** Whether a holiday covers a day. A yearly one comes back, also one over New Year. */
function covers({ datePeriod, occursAnnually }: HolidayRow, day: string): boolean {
  const { startDate: start, endDate: end = start } = datePeriod ?? {};
  if (!start || !end) return false;
  if (!occursAnnually) return start <= day && day <= end;
  const years = Number(end.slice(0, 4)) - Number(start.slice(0, 4));
  const year = Number(day.slice(0, 4));
  return [year - 1, year].some(
    (from) => inYear(start, from) <= day && day <= inYear(end, from + years),
  );
}

/**
 * Why a person does not work on a YYYY-MM-DD day, or undefined for a day on which they work. For a reminder that must not
 * reach somebody on a free day.
 *
 * Time off counts when it is approved and takes the whole working day, in one request or in several. A pending request is
 * no day off yet. A half day is none, except when other approved hours fill the rest. A holiday counts for the people and
 * the groups that it names.
 *
 * Read `timeOff.list` from a day before to a day after, because Clockify compares instants and people live in different
 * time zones. Throws a RangeError for a day or a working time that cannot be read, and for an unknown time zone when the
 * person has time off.
 */
export function dayOff(
  day: string,
  person: WorkingPerson,
  { timeOff, holidays, groups = [] }: DaysOff,
): DayOff | undefined {
  if (!isDay(day)) throw new RangeError(`${JSON.stringify(day)} is not a YYYY-MM-DD day`);
  const approved = timeOff.filter(
    ({ userId, status }) => userId === person.id && status?.statusType === "APPROVED",
  );
  if (takesAll(approved, day, person)) return { kind: "timeOff" };
  const isFor = ({ everyoneIncludingNew, userIds, userGroupIds }: HolidayRow) =>
    everyoneIncludingNew ||
    userIds?.includes(person.id) ||
    groups.some(
      ({ id, userIds: members }) =>
        id !== undefined && userGroupIds?.includes(id) && members?.includes(person.id),
    );
  const holiday = holidays.find((one) => covers(one, day) && isFor(one));
  if (holiday) return { kind: "holiday", name: holiday.name ?? "" };
  const weekday = WEEKDAYS[new Date(day).getUTCDay()]!;
  return person.workingDays.includes(weekday) ? undefined : { kind: "notWorkingDay" };
}
