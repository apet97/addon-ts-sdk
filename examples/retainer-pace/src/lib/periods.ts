import type { ClockifyRequestTypes } from "@apet97/clockify115-sdk";
import { dayIn, startOfDayIn } from "@apet97/clockify115-sdk/dates";
import { durationSeconds, roundDuration } from "@apet97/clockify115-sdk/domain";

const DAY_MS = 86_400_000;
const DAYS = [
  "SUNDAY",
  "MONDAY",
  "TUESDAY",
  "WEDNESDAY",
  "THURSDAY",
  "FRIDAY",
  "SATURDAY",
] as const;
const MODES: Partial<Record<string, "nearest" | "up" | "down">> = {
  "Round to nearest": "nearest",
  "Round up to": "up",
  "Round down to": "down",
};
/** The longest custom period, in days. The projection in addon.spec.json keeps two of them, for a carry rollover. */
export const MAX_PERIOD_DAYS = 92;
const MONDAY = 1;

/** How long one retainer period lasts. A custom period lasts a number of days. */
export type Period =
  | { readonly kind: "month" }
  | { readonly kind: "week" }
  | { readonly kind: "days"; readonly days: number };

/** The calendar part of a retainer. */
export interface Retainer {
  readonly period: Period;
  readonly startDay: string;
  readonly timeZone: string;
  readonly rollover: "none" | "carry";
}

/** How the workspace rounds each finished entry in reports. An unknown setting counts entries unrounded. */
export type Rounding =
  | { readonly kind: "off" }
  | {
      readonly kind: "on";
      readonly mode: "nearest" | "up" | "down";
      readonly step: number;
    }
  | { readonly kind: "unknown"; readonly setting: string };

/** The workspace settings that change a total or a pace. Days count from Sunday (0). */
export interface Calendar {
  readonly weekStart: number;
  readonly workingDays: readonly number[];
  readonly rounding: Rounding;
}

/** Calendar days [firstDay, endDay) and the instants where they start and end in the retainer's time zone. */
export interface Window {
  readonly firstDay: string;
  readonly endDay: string;
  readonly timeZone: string;
  readonly start: number;
  readonly end: number;
}

/** A retainer before its start day, or in a period. `previous` is the period whose unused hours carry over. */
export type Standing =
  | { readonly kind: "upcoming"; readonly startDay: string }
  | {
      readonly kind: "active";
      readonly current: Window;
      readonly previous: Window | undefined;
    };

/** No overrun, use already at the budget, or the local day on which the current rate reaches it. */
export type Overrun =
  | { readonly kind: "none" }
  | { readonly kind: "reached" }
  | { readonly kind: "projected"; readonly day: string };

/** Seconds expected by now for the working time that has passed, and seconds projected at the period end. */
export interface Pace {
  readonly expected: number;
  readonly projected: number;
  readonly overrun: Overrun;
}

/** The part of an entry that a total needs, in epoch milliseconds. A running timer has no end yet. */
export interface Counted {
  readonly startedAt: number;
  readonly endedAt: number | null;
}

const dayMs = (day: string) => Date.parse(day + "T00:00:00Z");
const dayAt = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const addDays = (day: string, days: number) =>
  dayAt(dayMs(day) + days * DAY_MS);
/** The last day of a period that ends before `day`. */
export const dayBefore = (day: string) => addDays(day, -1);
const weekday = (day: string) => new Date(dayMs(day)).getUTCDay();
const later = (a: string, b: string) => (a > b ? a : b);

/** Read the week start, working days and report rounding from the workspace settings. */
export function calendarOf(
  settings: ClockifyRequestTypes.WorkspaceSettingsDtoV1 | undefined,
): Calendar {
  const named = DAYS.findIndex((day) => day === settings?.weekStart);
  const round = settings?.round ?? {};
  const mode = MODES[round.round ?? ""];
  const minutes = Number(round.minutes);
  return {
    weekStart: named < 0 ? MONDAY : named,
    workingDays: DAYS.flatMap((day, index) =>
      settings?.workingDays?.includes(day) ? [index] : [],
    ),
    rounding: !settings?.timeRoundingInReports
      ? { kind: "off" }
      : mode && Number.isSafeInteger(minutes) && minutes > 0
        ? { kind: "on", mode, step: minutes * 60 }
        : { kind: "unknown", setting: `${round.round} ${round.minutes}` },
  };
}

/**
 * What the page says about rounding. The job asks the report for amounts of unrounded time, because no recording shows
 * how Clockify rounds them, so with rounding on, the hours and the amounts of a retainer do not agree.
 */
export function roundingNote(rounding: Rounding): string | undefined {
  switch (rounding.kind) {
    case "off":
      return undefined;
    case "on":
      return "The workspace rounds the time in reports. The hours here are rounded too. The amounts are not.";
    case "unknown":
      return `Unknown rounding setting "${rounding.setting}": entries count unrounded.`;
  }
}

/** The seconds an entry adds: a finished entry with the report rounding, a running timer unrounded until now. */
export function counted(
  { startedAt, endedAt }: Counted,
  rounding: Rounding,
  now: number,
): number {
  if (endedAt === null)
    return Math.max(0, Math.floor((now - startedAt) / 1000));
  const seconds = Math.round((endedAt - startedAt) / 1000);
  return rounding.kind === "on"
    ? roundDuration(
        durationSeconds(seconds),
        durationSeconds(rounding.step),
        rounding.mode,
      )
    : seconds;
}

function window(firstDay: string, endDay: string, timeZone: string): Window {
  return {
    firstDay,
    endDay,
    timeZone,
    start: Date.parse(startOfDayIn(firstDay, timeZone)),
    end: Date.parse(startOfDayIn(endDay, timeZone)),
  };
}

function span(retainer: Retainer, calendar: Calendar, day: string) {
  const { period } = retainer;
  if (period.kind === "month") {
    const first = day.slice(0, 8) + "01";
    const next = new Date(dayMs(first));
    next.setUTCMonth(next.getUTCMonth() + 1);
    return [first, dayAt(next.getTime())] as const;
  }
  const length = period.kind === "week" ? 7 : period.days;
  const offset =
    period.kind === "week"
      ? (weekday(day) - calendar.weekStart + 7) % 7
      : Math.round((dayMs(day) - dayMs(retainer.startDay)) / DAY_MS) % length;
  const first = addDays(day, -offset);
  return [first, addDays(first, length)] as const;
}

/** Find the period that contains `now` in the retainer's time zone, and the one before it for a carry rollover. */
export function standing(
  retainer: Retainer,
  calendar: Calendar,
  now: number,
): Standing {
  const { startDay, timeZone } = retainer;
  const today = dayIn(now, timeZone);
  if (today < startDay) return { kind: "upcoming", startDay };
  const [first, end] = span(retainer, calendar, today);
  const current = window(later(first, startDay), end, timeZone);
  if (retainer.rollover === "none" || current.firstDay === startDay)
    return { kind: "active", current, previous: undefined };
  const [before] = span(retainer, calendar, addDays(current.firstDay, -1));
  return {
    kind: "active",
    current,
    previous: window(later(before, startDay), current.firstDay, timeZone),
  };
}

/** Compare use with the working time that has passed, and project it to the period end at the same rate. */
export function pace(
  period: Window,
  calendar: Calendar,
  budget: number,
  used: number,
  now: number,
): Pace {
  const days: (readonly [string, number])[] = [];
  for (let day = period.firstDay; day < period.endDay; day = addDays(day, 1)) {
    if (!calendar.workingDays.includes(weekday(day))) continue;
    const start = Date.parse(startOfDayIn(day, period.timeZone));
    const end = Date.parse(startOfDayIn(addDays(day, 1), period.timeZone));
    days.push([day, Math.min(1, Math.max(0, (now - start) / (end - start)))]);
  }
  const elapsed = days.reduce((sum, [, done]) => sum + done, 0);
  const rate = elapsed > 0 ? used / elapsed : 0;
  let projected = used;
  let overrun: Overrun =
    used >= budget ? { kind: "reached" } : { kind: "none" };
  for (const [day, done] of days) {
    projected += rate * (1 - done);
    if (overrun.kind === "none" && projected >= budget)
      overrun = { kind: "projected", day };
  }
  return {
    expected: days.length ? (budget * elapsed) / days.length : 0,
    projected,
    overrun,
  };
}
