import { clockHourIn } from "@apet97/clockify-addon-sdk/define";
import {
  dayIn,
  localPeriod,
  type LocalPeriod,
} from "@apet97/clockify115-sdk/dates";
import {
  DAYS_OF_WEEK,
  type ClockifyApi,
} from "@apet97/clockify115-sdk/requests";

export type Weekday = ClockifyApi.DayOfWeek;

const DAY_MS = 86_400_000;
const MORNING_FROM = 9;
const MORNING_UNTIL = 12;
/** The time zones where a day begins first and ends last. */
const FIRST_ZONE = "Etc/GMT-14";
const LAST_ZONE = "Etc/GMT+12";

export const addDays = (day: string, days: number): string =>
  new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);

/** The seven days from this one on. */
export const sevenDays = (first: string): string[] =>
  DAYS_OF_WEEK.map((_, index) => addDays(first, index));

export const weekdayOf = (day: string): Weekday =>
  // DAYS_OF_WEEK begins with Monday, and getUTCDay with Sunday.
  DAYS_OF_WEEK[(new Date(day).getUTCDay() + 6) % 7]!;

/** The Monday and the Wednesday of this week. A week begins when it is Monday in the first time zone. */
export function reminderDays(now: number): {
  readonly monday: string;
  readonly wednesday: string;
} {
  const today = dayIn(now, FIRST_ZONE);
  const monday = addDays(today, -DAYS_OF_WEEK.indexOf(weekdayOf(today)));
  return { monday, wednesday: addDays(monday, 2) };
}

/** 9:00 to 12:00 of a day on the clock of a time zone. In a zone that does not exist it is the last morning on earth. */
export function morningOf(
  day: string,
  timeZone: string,
): { readonly start: number; readonly end: number } {
  const zone = isTimeZone(timeZone) ? timeZone : LAST_ZONE;
  return {
    start: Date.parse(clockHourIn(day, MORNING_FROM, zone)),
    end: Date.parse(clockHourIn(day, MORNING_UNTIL, zone)),
  };
}

/** Whether a morning with this end is over. At 12:00 sharp it is. */
export const isOver = (end: number, now: number): boolean => end <= now;

/** Whether a morning has begun, and was not over when the job looked last. At 9:00 sharp it has begun. */
export const isUnderWay = (
  { start, end }: { readonly start: number; readonly end: number },
  lookedAt: number,
  now: number,
): boolean => start <= now && !isOver(end, lookedAt);

/** The same for the day of a morning, from its first minute on earth to the end of its last morning. */
export const isDayUnderWay = (
  day: string,
  lookedAt: number,
  now: number,
): boolean =>
  isUnderWay(
    {
      start: Date.parse(`${day}T00:00+14:00`),
      end: morningOf(day, LAST_ZONE).end,
    },
    lookedAt,
    now,
  );

export function isTimeZone(name: string): boolean {
  try {
    return dayIn(0, name) !== "";
  } catch {
    return false;
  }
}

/**
 * The last full week before a day, as an approval request covers it: seven days from the week start in the person's
 * own profile, midnight to midnight in the person's time zone. The week start of the workspace does not count.
 */
export function lastWeek(
  day: string,
  person: { readonly timeZone: string; readonly weekStart: Weekday },
): LocalPeriod {
  const week = (of: string) => localPeriod(of, { ...person, period: "week" });
  return week(addDays(week(day).from, -1));
}
