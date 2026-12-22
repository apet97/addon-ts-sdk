import { dayOf, startOfDayIn } from "./days";
import { hoursToMilliseconds } from "./reports";

const DAY_MS = 86_400_000;

type Entry = {
  readonly timeInterval?: { readonly start?: string | null; readonly end?: string | null } | null;
};
type Span = { start: number; end: number };

/**
 * The time in which somebody worked, in order: overlapping entries count once, and an entry that starts when another
 * one ends continues it. An entry without an end, or that ends before it starts, is left out.
 */
function workedSpans(entries: Iterable<Entry>): Span[] {
  const spans: Span[] = [];
  const sorted = Array.from(entries, ({ timeInterval }) => ({
    start: Date.parse(timeInterval?.start ?? ""),
    end: Date.parse(timeInterval?.end ?? ""),
  }))
    .filter(({ start, end }) => end > start)
    .sort((a, b) => a.start - b.start);
  for (const span of sorted) {
    const last = spans.at(-1);
    if (last && span.start <= last.end) last.end = Math.max(last.end, span.end);
    else spans.push(span);
  }
  return spans;
}

/**
 * The milliseconds that one person worked on each local day (YYYY-MM-DD), split at local midnight: a shift from 22:00
 * to 06:00 gives 2 hours to the first day and 6 to the second. Overlapping entries count once. The hours are those that
 * passed, so the night of a clock change has one hour more or less. A day without work has no key.
 *
 * Pass the entries of one person, and read from the day before the first day that you show: an entry belongs to
 * the read of the day on which it starts, so a shift that began the evening before is otherwise missing.
 */
export function workedDays(entries: Iterable<Entry>, timeZone: string): Map<string, number> {
  const days = new Map<string, number>();
  for (const { start, end } of workedSpans(entries)) {
    let from = start;
    while (from < end) {
      const day = dayOf(from, timeZone);
      // The next local midnight. A zone that skipped a whole day needs a step more.
      let next = Date.parse(`${day}T00:00:00Z`);
      let midnight: number;
      do {
        next += DAY_MS;
        midnight = Date.parse(startOfDayIn(new Date(next).toISOString().slice(0, 10), timeZone));
      } while (midnight <= from);
      const to = Math.min(end, midnight);
      days.set(day, (days.get(day) ?? 0) + to - from);
      from = to;
    }
  }
  return days;
}

/** Work without a long pause, such as one night shift. */
export interface WorkShift {
  readonly start: string;
  readonly end: string;
  /** The milliseconds worked, without the pauses. Overlapping entries count once. */
  readonly worked: number;
  /** The milliseconds of rest since the shift before, or undefined for the first one. */
  readonly restBefore: number | undefined;
}

/**
 * The shifts of one person, in order, each with the rest before it. A pause of up to `longestPause` hours belongs to the
 * shift, and a longer one ends it. Choose it well below the rest that the rule asks for: with 11 hours of rest and
 * `longestPause: 4`, a rest of 7 hours is a short rest and not a pause. A shift belongs to the local day of its start
 * (`dayIn(shift.start, timeZone)`), whatever midnight it passes. Two shifts never count the same minute.
 *
 * Pass the entries of one person, and read some days before the first day that you judge, so that its rest is known.
 */
export function workShifts(
  entries: Iterable<Entry>,
  { longestPause }: { readonly longestPause: number },
): WorkShift[] {
  if (!(longestPause >= 0)) throw new RangeError("longestPause must be a number of hours.");
  const pause = hoursToMilliseconds(longestPause);
  const shifts: (Span & { worked: number; rest: number | undefined })[] = [];
  for (const { start, end } of workedSpans(entries)) {
    const last = shifts.at(-1);
    if (last && start - last.end <= pause) {
      last.end = end;
      last.worked += end - start;
    } else shifts.push({ start, end, worked: end - start, rest: last && start - last.end });
  }
  return shifts.map(({ start, end, worked, rest }) => ({
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString(),
    worked,
    restBefore: rest,
  }));
}
