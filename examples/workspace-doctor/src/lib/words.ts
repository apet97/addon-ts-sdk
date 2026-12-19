import { toMajor } from "@apet97/clockify115-sdk/money";
import type { Money } from "./model.js";

const MINUTE_MS = 60_000;

/** "80.00 EUR". The currency is always shown. */
export function money({ amount, currency }: Money): string {
  return `${toMajor(amount).toFixed(2)} ${currency}`;
}

/** "2 h 05 min", "45 min", "0 min". */
export function duration(seconds: number): string {
  const minutes = Math.round(Math.abs(seconds) / 60);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const sign = seconds < 0 ? "-" : "";
  if (!hours) return `${sign}${rest} min`;
  return `${sign}${hours} h ${String(rest).padStart(2, "0")} min`;
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** The singular or plural form for a count. */
export function verb(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

/** The calendar day of an instant in a zone, as YYYY-MM-DD. */
export function localDay(instant: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(instant));
}

/** "8 Mar 2026". */
export function dayText(day: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(new Date(`${day}T00:00:00Z`));
}

/** "01:30" on the clock in a zone. */
export function clock(instant: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(instant));
}

/** "15 Dec 2026, 09:00" in a zone. */
export function when(instant: string, timeZone: string): string {
  return `${dayText(localDay(instant, timeZone))}, ${clock(instant, timeZone)}`;
}

/** The zone's offset from UTC at an instant, in minutes. */
export function offsetMinutes(instant: string, timeZone: string): number {
  const name =
    new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" })
      .formatToParts(new Date(instant))
      .find((part) => part.type === "timeZoneName")?.value ?? "GMT";
  const match = /GMT([+-])(\d{2}):(\d{2})/.exec(name);
  if (!match) return 0;
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  return match[1] === "-" ? -minutes : minutes;
}

/** Elapsed whole seconds between two instants. */
export function elapsedSeconds(start: string, end: string): number {
  return Math.round((Date.parse(end) - Date.parse(start)) / 1000);
}

/** Whole minutes in a span of milliseconds. */
export function minutes(ms: number): number {
  return Math.round(ms / MINUTE_MS);
}
