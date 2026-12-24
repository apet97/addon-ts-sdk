import { addDays, type Calendar, type Occurrence, type Series } from "./ics.js";
import type { Row } from "./store.js";

/** How far from the shown days the add-on looks for the other occurrences of a series. */
export const NEAR_DAYS = 31;

/** The lasting key of an occurrence: the event, and the start that its series gave it. */
export const keyOf = ({
  event,
  original,
}: Pick<Occurrence, "event" | "original">) => JSON.stringify([event, original]);

export function daysOf(from: string, to: string): string[] {
  const days = [];
  for (let day = from; day <= to; day = addDays(day, 1)) days.push(day);
  return days;
}

const dayOf = (wall: string) => wall.slice(0, 10);
const timeOf = (wall: string) => wall.slice(11);
const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();
const minuteOf = (wall: string) =>
  Date.parse(`${dayOf(wall)}T${timeOf(wall) || "00:00:00"}Z`) / 60_000;

interface Lost {
  readonly key: string;
  readonly event: string;
  readonly original: string;
  /** The original start, or the day of an event that did not repeat. */
  readonly at: string;
  readonly unsure: boolean;
}

/** Whether the rule of the series still gives this start. When the calendar does not have it, somebody cancelled it. */
const isPlanned = (part: Series, original: string) =>
  original !== "" && part.planned(dayOf(original)).includes(original);

/** Whether the series still has the weekday and time of a stored occurrence that it lacks: then it was deleted. */
function deleted(part: Series, { original }: Lost, near: readonly string[]) {
  if (!original) return false;
  if (isPlanned(part, original)) return true;
  return (
    part.unit === "week" &&
    near.some(
      (day) =>
        weekday(day) === weekday(dayOf(original)) &&
        part.planned(day).some((wall) => timeOf(wall) === timeOf(original)),
    )
  );
}

/** How far the series moved: the distance that fits the most occurrences, and then the shortest one. */
function bestShift(
  lost: readonly Lost[],
  free: readonly string[],
  together: (a: string, b: string) => boolean,
): number | undefined {
  const shifts = new Map<number, { fits: number; days: number }>();
  for (const { at } of lost)
    for (const wall of free) {
      if (!together(at, wall)) continue;
      const shift = minuteOf(wall) - minuteOf(at);
      const { fits, days } = shifts.get(shift) ?? { fits: 0, days: 0 };
      const apart = Math.abs(minuteOf(dayOf(wall)) - minuteOf(dayOf(at)));
      shifts.set(shift, { fits: fits + 1, days: days + apart });
    }
  return [...shifts]
    .sort(
      ([a, one], [b, two]) =>
        two.fits - one.fits || one.days - two.days || Math.abs(a) - Math.abs(b),
    )
    .at(0)?.[0];
}

/** The minutes between the two nearest days of the occurrences, or no limit for one day. */
function stepOf(walls: readonly string[]) {
  const days = [...new Set(walls.map(dayOf))].sort();
  const gaps = days
    .slice(1)
    .map((day, index) => minuteOf(day) - minuteOf(days[index] ?? day));
  return Math.min(...gaps);
}

/**
 * Read the occurrences near the shown days, and find the new key of each stored one whose series moved.
 *
 * "All events" gives each occurrence another original start, so the stored key names an occurrence that the series does
 * not have. "This and following events" does the same in a new event. Such a stored occurrence belongs to the one that
 * is as far away as for the others, in the same week, or for a monthly or yearly series in the same month or year.
 *
 * An occurrence `unsure` of its entry can have one, so a new occurrence must not get a second one. It belongs to the
 * nearest new occurrence in any week that is less than one step of the series away. One that somebody cancelled belongs
 * to no other.
 */
export function followSeries(
  calendar: Calendar,
  stored: readonly Pick<Row, "occurrence" | "day" | "state">[],
  { from, to }: { readonly from: string; readonly to: string },
  weekOf: (day: string) => string,
) {
  const near = daysOf(addDays(from, -NEAR_DAYS), addDays(to, NEAR_DAYS));
  const lost = new Map<string, Lost>();
  for (const { occurrence, day, state } of stored) {
    const [event, original] = JSON.parse(occurrence) as [string, string];
    lost.set(occurrence, {
      key: occurrence,
      event,
      original,
      at: original || day,
      unsure: state === "unsure" || state === "creating",
    });
  }
  const events = Map.groupBy(calendar.series, ({ event }) => event);
  const storedOf = Map.groupBy(lost.values(), ({ event }) => event);
  const occurrences = new Map<string, Occurrence>();
  const moved = new Map<string, string>();
  for (const [event, parts] of events) {
    parts.sort((a, b) => (a.from < b.from ? -1 : 1));
    const mine = storedOf.get(event) ?? [];
    const days = [...near, ...mine.map(({ at }) => dayOf(at))];
    const read = parts.map((part) => ({ part, items: part.occurrences(days) }));
    // The later part of a split series is right about a start that both have.
    for (const { items } of read)
      for (const item of items) occurrences.set(keyOf(item), item);
    const missing = mine.filter(({ key }) => !occurrences.has(key));
    for (const { part, items } of read) {
      let left = missing.filter(
        (item) =>
          parts.findLast(({ from }) => from <= dayOf(item.at)) === part &&
          !deleted(part, item, near),
      );
      const free = new Map(
        items
          .filter((item) => !lost.has(keyOf(item)))
          .map((item) => [item.wall, keyOf(item)]),
      );
      const unitOf = (wall: string) =>
        part.unit === "week"
          ? weekOf(dayOf(wall))
          : wall.slice(0, part.unit === "month" ? 7 : 4);
      const together = (a: string, b: string) => unitOf(a) === unitOf(b);
      for (;;) {
        const shift = bestShift(left, [...free.keys()], together);
        if (shift === undefined) break;
        left = left.filter(({ key, at }) => {
          const wall = [...free.keys()].find(
            (other) =>
              minuteOf(other) - minuteOf(at) === shift && together(at, other),
          );
          const target = wall === undefined ? undefined : free.get(wall);
          if (wall === undefined || target === undefined) return true;
          moved.set(key, target);
          free.delete(wall);
          return false;
        });
      }
      const step = stepOf(items.map(({ wall }) => wall));
      for (const { key, at, original, unsure } of missing) {
        if (!unsure || moved.has(key)) continue;
        if (parts.some((one) => isPlanned(one, original))) continue;
        const apart = (wall: string) => Math.abs(minuteOf(wall) - minuteOf(at));
        const [wall] = [...free.keys()].sort((a, b) => apart(a) - apart(b));
        const target = wall === undefined ? undefined : free.get(wall);
        if (wall === undefined || target === undefined || apart(wall) >= step)
          continue;
        moved.set(key, target);
        free.delete(wall);
      }
    }
  }
  return { occurrences, moved };
}
