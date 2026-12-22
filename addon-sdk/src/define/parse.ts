import { localWallClock, wallClockFormatter } from "./days";

const DAY_MS = 86_400_000;

/** The records of a CSV text, or the row where a quoted field does not close. */
export type ParsedCsv =
  | { readonly ok: true; readonly records: readonly (readonly string[])[] }
  | { readonly ok: false; readonly openRow: number };

/** Read comma-separated records as RFC 4180 writes them. Record N is row N of a spreadsheet; a blank line stays a record. */
export function parseCsv(text: string): ParsedCsv {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;
  let openRow = 0;
  for (let at = text.startsWith("\uFEFF") ? 1 : 0; at < text.length; at++) {
    const char = text[at];
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[at + 1] === '"') field += text[++at];
      else quoted = false;
    } else if (char === '"' && field === "") {
      quoted = true;
      openRow = records.length + 1;
    } else if (char === ",") {
      record.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[at + 1] === "\n") at++;
      record.push(field);
      records.push(record);
      record = [];
      field = "";
    } else field += char;
  }
  if (quoted) return { ok: false, openRow };
  if (field !== "" || record.length > 0) records.push([...record, field]);
  return { ok: true, records };
}

/** A date and time that `parseTime` read. */
export interface ParsedTime {
  /** The instant in milliseconds, as `Date.parse` gives it. */
  readonly time: number;
  /** True when no clock of the time zone showed this time, because a clock change skipped it. */
  readonly skipped: boolean;
}

/** The seconds and the offset can be missing. */
const TIME =
  /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(:\d{2})?(?:Z|([+-])([01]\d|2[0-3]):?([0-5]\d))?$/i;

/**
 * Read a date and time that a person or a file wrote, such as `2026-12-05 09:00` or `2026-12-05T09:00:30+01:00`. A text
 * without an offset is local time in `timeZone`. The answer is `undefined` for anything else, also for a day that does
 * not exist: `Date.parse` reads 30 February as 2 March.
 *
 * A clock change repeats an hour or skips one. A repeated time is the first of the two. A skipped time has
 * `skipped: true`: refuse it when a person can correct the text. Its `time` takes the offset before the change, as
 * Clockify's own lists do, so 02:30 becomes 03:30. Throws for an unknown zone.
 */
export function parseTime(text: string, timeZone: string): ParsedTime | undefined {
  const format = wallClockFormatter(timeZone);
  const match = TIME.exec(text.trim());
  if (!match) return undefined;
  const [, day, minute, second = ":00", sign, hours, minutes] = match;
  const local = `${day}T${minute}${second}`;
  const wallClock = Date.parse(`${local}Z`);
  if (Number.isNaN(wallClock) || !new Date(wallClock).toISOString().startsWith(local))
    return undefined;
  if (sign) {
    const offset = (Number(hours) * 60 + Number(minutes)) * 60_000;
    return { time: sign === "-" ? wallClock + offset : wallClock - offset, skipped: false };
  }
  if (/z$/i.test(match[0])) return { time: wallClock, skipped: false };
  const withOffsetAt = (instant: number) => wallClock - (localWallClock(format, instant) - instant);
  const before = withOffsetAt(wallClock - DAY_MS);
  const time = [before, withOffsetAt(wallClock + DAY_MS)].find(
    (instant) => localWallClock(format, instant) === wallClock,
  );
  return { time: time ?? before, skipped: time === undefined };
}
