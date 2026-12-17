import { startOfDayIn } from "@apet97/clockify115-sdk/dates";
import {
  DAYS_OF_WEEK,
  type ClockifyApi,
} from "@apet97/clockify115-sdk/requests";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const DAYS_IN_WEEK = 7;

/** One day of the week, as Clockify names it. */
export type Weekday = ClockifyApi.DayOfWeek;

/** When the report of the last full week is due: a day and an hour in a time zone. */
export interface Schedule {
  readonly weekStart: Weekday;
  readonly day: Weekday;
  readonly hour: number;
  readonly timeZone: string;
}

/** Seven calendar days in a time zone, and the instants where they start and end. */
export interface Week {
  readonly firstDay: string;
  readonly lastDay: string;
  readonly timeZone: string;
  readonly start: string;
  readonly end: string;
}

const addDays = (day: string, days: number) =>
  new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);

const dayNumber = (day: Weekday) =>
  (DAYS_OF_WEEK.indexOf(day) + 1) % DAYS_IN_WEEK;

function wallClock(at: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((item) => item.type === type)?.value);
  return Date.UTC(
    part("year"),
    part("month") - 1,
    part("day"),
    part("hour"),
    part("minute"),
    part("second"),
  );
}

/** The week of seven calendar days from firstDay in a time zone. */
export function weekFrom(firstDay: string, timeZone: string): Week {
  return {
    firstDay,
    lastDay: addDays(firstDay, DAYS_IN_WEEK - 1),
    timeZone,
    start: startOfDayIn(firstDay, timeZone),
    end: startOfDayIn(addDays(firstDay, DAYS_IN_WEEK), timeZone),
  };
}

/**
 * The newest full week whose report is due at `now`. A week is due from the first send day and hour after it ends.
 * The day and the hour are wall-clock time in the time zone of the schedule.
 */
export function dueWeek(schedule: Schedule, now: number): Week {
  const wall = wallClock(now, schedule.timeZone);
  const today = new Date(wall).toISOString().slice(0, 10);
  const start = dayNumber(schedule.weekStart);
  const sinceStart =
    (new Date(wall).getUTCDay() - start + DAYS_IN_WEEK) % DAYS_IN_WEEK;
  const current = addDays(today, -sinceStart);
  const sendDay = addDays(
    current,
    (dayNumber(schedule.day) - start + DAYS_IN_WEEK) % DAYS_IN_WEEK,
  );
  const due = wall >= Date.parse(sendDay) + schedule.hour * HOUR_MS;
  return weekFrom(
    addDays(current, due ? -DAYS_IN_WEEK : -2 * DAYS_IN_WEEK),
    schedule.timeZone,
  );
}

/** The first day of the week in the workspace settings. Clockify starts a week on Monday when the settings name no day. */
export function weekStartOf(settings: object | undefined): Weekday {
  if (!settings || !("weekStart" in settings) || !settings.weekStart)
    return "MONDAY";
  const day = DAYS_OF_WEEK.find((item) => item === settings.weekStart);
  if (!day) throw new TypeError("The day of the week is not valid.");
  return day;
}
