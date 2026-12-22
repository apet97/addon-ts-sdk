import { dates } from "../generated/behavior-policy";
import { isDay } from "./inputs";

// The peer's `startOfDayIn` (@apet97/clockify115-sdk/dates), kept here so `dayWindow` stays synchronous and the
// `/define` entry loads without the optional peer. tests/kit-gaps.test.ts checks both agree.

function wallClockFormatter(timeZone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    era: "short",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  });
}

/** The local date and time at an instant, in milliseconds as if it were UTC. */
function localWallClock(format: Intl.DateTimeFormat, instant: number): number {
  const parts = format.formatToParts(new Date(instant));
  const part = (type: string) => parts.find((item) => item.type === type)?.value;
  const year = Number(part("year"));
  const wallClock = new Date(0);
  wallClock.setUTCFullYear(
    part("era") === "BC" ? 1 - year : year,
    Number(part("month")) - 1,
    Number(part("day")),
  );
  wallClock.setUTCHours(
    Number(part("hour")),
    Number(part("minute")),
    Number(part("second")),
    ((instant % 1000) + 1000) % 1000,
  );
  return wallClock.getTime();
}

/** The first instant of a YYYY-MM-DD day in a time zone, as an ISO string. Throws for an unknown zone. */
export function startOfDayIn(day: string, timeZone: string): string {
  const format = wallClockFormatter(timeZone);
  const midnight = Date.parse(`${day}T00:00:00.000Z`);
  if (Number.isNaN(midnight))
    throw new RangeError(`${JSON.stringify(day)} is not a YYYY-MM-DD day`);
  const reached = (instant: number) => localWallClock(format, instant) >= midnight;
  let instant = midnight;
  for (let pass = 0; pass < dates.offsetCorrections; pass += 1)
    instant = midnight - (localWallClock(format, instant) - instant);
  if (!reached(instant) || reached(instant - 1)) {
    let before = midnight - dates.midnightBefore;
    instant = midnight + dates.midnightAfter;
    while (instant - before > 1) {
      const middle = before + Math.floor((instant - before) / 2);
      if (reached(middle)) instant = middle;
      else before = middle;
    }
  }
  return new Date(instant).toISOString();
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/**
 * The instant when a clock in a time zone shows `hour` on a YYYY-MM-DD day, as an ISO string. 9 is 09:00 and 9.5 is
 * 09:30. Use it instead of adding hours to the start of a day: on the day of a clock change the start of the day plus
 * nine hours is 08:00 or 10:00. An hour that the clock shows twice is the first one. An hour that the clock skips is
 * read with the offset before the change, so 02:30 becomes 03:30. Throws a RangeError for a bad day, hour or zone.
 */
export function clockHourIn(day: string, hour: number, timeZone: string): string {
  if (!isDay(day)) throw new RangeError(`${JSON.stringify(day)} is not a YYYY-MM-DD day`);
  if (!(hour >= 0 && hour < 24)) throw new RangeError(`${hour} is not an hour from 0 to below 24`);
  const format = wallClockFormatter(timeZone);
  const wanted = Date.parse(`${day}T00:00:00.000Z`) + Math.round(hour * HOUR_MS);
  // One day away is outside the change, on each side of it, in every time zone.
  const [before, after] = [wanted - DAY_MS, wanted + DAY_MS].map(
    (near) => wanted - (localWallClock(format, near) - near),
  ) as [number, number];
  const shown = [before, after].find((instant) => localWallClock(format, instant) === wanted);
  return new Date(shown ?? before).toISOString();
}
