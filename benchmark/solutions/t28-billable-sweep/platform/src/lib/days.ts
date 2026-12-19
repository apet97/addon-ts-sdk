export const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The UTC instant of local midnight on a calendar day in a time zone. */
export function midnight(day: string, timeZone: string) {
  const guess = Date.parse(`${day}T00:00:00Z`);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(guess));
  const get = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value);
  const local = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second"),
  );
  return guess - (local - guess);
}

/** [start, end) instants of the calendar days from..to (inclusive) in a time zone. */
export function dayRange(from: string, to: string, timeZone: string) {
  const next = new Date(Date.parse(`${to}T00:00:00Z`) + 86_400_000)
    .toISOString()
    .slice(0, 10);
  return [midnight(from, timeZone), midnight(next, timeZone)] as const;
}

/** The calendar day (YYYY-MM-DD) of an instant in a time zone. */
export function localDay(instant: string | number, timeZone: string) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(instant));
}
