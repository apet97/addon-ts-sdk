import { parseTime } from "@apet97/clockify-addon-sdk/define";

/**
 * A small reader for iCalendar files (RFC 5545): events, daily, weekly, monthly and yearly repeats, moved and deleted
 * occurrences, and the time zones that the file defines. It names each event that it cannot read. It tests one day at a
 * time against a rule, and it counts its work, so no calendar can keep the add-on busy.
 */

const DAY_MS = 86_400_000;
const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const TEXT_ESCAPES = /\\([\\;,nN])/g;
/**
 * How much work one calendar may cost, counted in tests of one day against a rule. It is enough for 50,000 events, and it
 * takes a server a few seconds at most.
 */
const MOST_WORK = 4_000_000;
/** The work of finding the instant of a clock time. */
const INSTANT_WORK = 40;
/** Rule parts that the reader does not know change which days count, so it reads no rule that has one. */
const RULE_PARTS = new Set(
  "FREQ INTERVAL COUNT UNTIL WKST BYDAY BYMONTHDAY BYMONTH BYSETPOS".split(" "),
);

/** The file is not a whole calendar. The message is for the person. */
export class CalendarProblem extends Error {}
/** One event that the reader cannot read. The message says why. */
class EventProblem extends Error {}

interface Property {
  readonly name: string;
  readonly params: Readonly<Record<string, string>>;
  readonly value: string;
}
interface Component {
  readonly name: string;
  readonly properties: Property[];
  readonly parts: Component[];
}

/** A date, or a date and time as a clock shows it, in milliseconds as if it were UTC. */
interface Wall {
  readonly at: number;
  readonly allDay: boolean;
  /** Undefined for a time that belongs to no zone: the clock of the person shows it. */
  readonly zone?: string;
}

/** One occurrence. A timed one has its instants. An all-day one has its first day and the day after its last. */
export type Occurrence = {
  /** The event, the same for each part of a series that was split. */
  readonly event: string;
  /** The start that the series gave this occurrence, as its clock shows it, or "" for an event that does not repeat. */
  readonly original: string;
  /** The start that tells this occurrence from the others: the original one, or the start of an event that does not repeat. */
  readonly wall: string;
  readonly title: string;
} & (
  | { readonly allDay: true; readonly from: string; readonly until: string }
  | { readonly allDay: false; readonly start: number; readonly end: number }
);

/** One event with its repeat rule. "This and following events" splits a series into several of them. */
export interface Series {
  readonly event: string;
  /** The first day that this part of a split series has. "" for the first part. */
  readonly from: string;
  readonly repeats: boolean;
  /** The span in which the occurrences are the same again: a week for a daily or weekly rule, and without a rule. */
  readonly unit: "week" | "month" | "year";
  /** The starts of the occurrences on this day as their clock shows them, also of deleted ones. */
  planned(day: string): string[];
  /** The occurrences whose original start is on one of these days, and each one that was moved. */
  occurrences(days: Iterable<string>): Occurrence[];
}
export interface Calendar {
  readonly series: readonly Series[];
  /** Each event that the reader cannot read, with the reason. */
  readonly unread: readonly {
    readonly event: string;
    readonly title: string;
    readonly reason: string;
  }[];
}

const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);
const dayAt = (day: string) => Date.parse(`${day}T00:00:00Z`);
/** The day that is `count` days after `day`. */
export const addDays = (day: string, count: number) =>
  dayOf(dayAt(day) + count * DAY_MS);
/** The start of an occurrence as text: a day, or a day and a time. */
const wallText = ({ at, allDay }: Wall) =>
  new Date(at).toISOString().slice(0, allDay ? 10 : 19);

/** The events and time zones of every calendar in a file. */
function parseFile(text: string): Component[] {
  const lines = text
    .replace(/^\uFEFF/, "")
    .replace(/\r?\n[ \t]/g, "")
    .split(/\r?\n/)
    .filter((line) => line.trim());
  if (lines[0]?.trim().toUpperCase() !== "BEGIN:VCALENDAR")
    throw new CalendarProblem(
      "The address answers with something that is not a calendar, such as a sign-in page.",
    );
  const root: Component = { name: "", properties: [], parts: [] };
  const open = [root];
  for (const line of lines) {
    const [, head = "", value = ""] =
      /^((?:"[^"]*"|[^":])*):(.*)$/s.exec(line) ?? [];
    const [name = "", ...params] =
      head.match(/(?:"[^"]*"|[^";])+/g)?.map((part) => part.trim()) ?? [];
    const upper = name.toUpperCase();
    const current = open.at(-1) ?? root;
    if (upper === "BEGIN") {
      const part = {
        name: value.trim().toUpperCase(),
        properties: [],
        parts: [],
      };
      current.parts.push(part);
      open.push(part);
    } else if (upper === "END") {
      if (open.length < 2 || current.name !== value.trim().toUpperCase())
        throw new CalendarProblem("The calendar is damaged.");
      open.pop();
    } else
      current.properties.push({
        name: upper,
        value,
        params: Object.fromEntries(
          params.map((param) => {
            const [key = "", ...rest] = param.split("=");
            return [key.toUpperCase(), rest.join("=").replaceAll('"', "")];
          }),
        ),
      });
  }
  // Half a file would look like a calendar whose other events were deleted.
  if (open.length > 1)
    throw new CalendarProblem("The calendar arrived only in part.");
  return root.parts.flatMap(({ parts }) => parts);
}

const first = (part: Component, name: string) =>
  part.properties.find((property) => property.name === name);
const all = (part: Component, name: string) =>
  part.properties.filter((property) => property.name === name);

function readWall({ value, params }: Property): Wall {
  const [, year, month, day, time, utc] =
    /^(\d{4})(\d\d)(\d\d)(?:T(\d{6})(Z?))?$/.exec(value.trim()) ?? [];
  const clock = time ? time.replace(/(\d\d)(?=\d)/g, "$1:") : "00:00:00";
  const at = Date.parse(`${year}-${month}-${day}T${clock}Z`);
  if (Number.isNaN(at) || dayOf(at) !== `${year}-${month}-${day}`)
    throw new EventProblem("It has a date that does not exist.");
  const zone = utc ? "UTC" : params.TZID;
  return { at, allDay: !time, ...(time && zone ? { zone } : {}) };
}

/** A length such as P1DT2H30M or P2W, in milliseconds. */
function readLength(value: string): number {
  const match =
    /^\+?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(
      value.trim(),
    );
  if (!match) throw new EventProblem("It has a length that is not valid.");
  const [weeks = 0, days = 0, hours = 0, minutes = 0, seconds = 0] = match
    .slice(1)
    .map((part) => Number(part ?? 0));
  return (
    ((((weeks * 7 + days) * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000
  );
}

/**
 * Whether a repeat rule has an occurrence on a day, without its UNTIL. Days are milliseconds at midnight. It calls
 * `spend` for each day that it tests.
 */
function ruleOf(value: string, start: number, spend: () => void) {
  const parts = new Map(
    value
      .trim()
      .toUpperCase()
      .split(";")
      .filter(Boolean)
      .map((part) => part.split("=") as [string, string | undefined]),
  );
  const unknown = [...parts.keys()].find((part) => !RULE_PARTS.has(part));
  if (unknown)
    throw new EventProblem(
      `Its repeat rule has ${unknown}, which is not read.`,
    );
  const numbers = (name: string, highest: number) => {
    const list = parts.get(name)?.split(",").map(Number) ?? [];
    if (list.some((n) => !Number.isInteger(n) || !n || Math.abs(n) > highest))
      throw new EventProblem(
        `Its repeat rule has a ${name} that is not valid.`,
      );
    return list;
  };
  const freq = parts.get("FREQ") ?? "";
  if (!["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(freq))
    throw new EventProblem(
      `It repeats ${freq.toLowerCase() || "without a frequency"}, which is not read.`,
    );
  const byDay = (parts.get("BYDAY")?.split(",") ?? []).map((text) => {
    const [, nth, name = ""] = /^([+-]?\d+)?([A-Z]{2})$/.exec(text) ?? [];
    const weekday = WEEKDAYS.indexOf(name);
    if (weekday < 0)
      throw new EventProblem("Its repeat rule has a BYDAY that is not valid.");
    return { weekday, nth: Number(nth ?? 0) };
  });
  const [interval = 1] = numbers("INTERVAL", 10_000);
  const [count] = numbers("COUNT", 100_000);
  const months = numbers("BYMONTH", 12);
  const monthDays = numbers("BYMONTHDAY", 31);
  const positions = numbers("BYSETPOS", 366);
  const monthly = freq === "MONTHLY" || freq === "YEARLY";
  if (
    (positions.length &&
      !(monthly && (freq === "MONTHLY" || months.length === 1))) ||
    (byDay.some(({ nth }) => nth) && !monthly) ||
    (freq === "YEARLY" && !months.length && (byDay.length || monthDays.length))
  )
    throw new EventProblem("Its repeat rule is of a kind that is not read.");
  const from = new Date(start);
  const weekStart = Math.max(0, WEEKDAYS.indexOf(parts.get("WKST") ?? "MO"));
  const weekOf = (at: number) => Math.floor((at / DAY_MS + 4 - weekStart) / 7);

  /** The days of the month of `date` that the rule names, in order. */
  const daysOfMonth = (date: Date): number[] => {
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth();
    const length = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const firstWeekday = new Date(Date.UTC(year, month, 1)).getUTCDay();
    const days = Array.from({ length }, (_, index) => index + 1).filter(
      (day) =>
        (!monthDays.length ||
          monthDays.includes(day) ||
          monthDays.includes(day - length - 1)) &&
        (!byDay.length ||
          byDay.some(
            ({ weekday, nth }) =>
              (firstWeekday + day - 1) % 7 === weekday &&
              (!nth ||
                nth === Math.ceil(day / 7) ||
                nth === -Math.ceil((length - day + 1) / 7)),
          )) &&
        (monthDays.length > 0 || byDay.length > 0 || day === from.getUTCDate()),
    );
    return positions.length
      ? days.filter(
          (_, index) =>
            positions.includes(index + 1) ||
            positions.includes(index - days.length),
        )
      : days;
  };

  // The days come mostly in order, so it keeps the days of one month.
  let kept = Number.NaN;
  let days: readonly number[] = [];
  const inMonth = (date: Date) => {
    const month = date.getUTCFullYear() * 12 + date.getUTCMonth();
    if (month !== kept) days = daysOfMonth(date);
    kept = month;
    return days.includes(date.getUTCDate());
  };

  const has = (at: number): boolean => {
    spend();
    // The first start belongs to the series, also when the rule does not name its day.
    if (at <= start) return at === start;
    const date = new Date(at);
    if (freq === "YEARLY") {
      if ((date.getUTCFullYear() - from.getUTCFullYear()) % interval)
        return false;
      const allowed = months.length ? months : [from.getUTCMonth() + 1];
      return allowed.includes(date.getUTCMonth() + 1) && inMonth(date);
    }
    if (months.length && !months.includes(date.getUTCMonth() + 1)) return false;
    if (freq === "MONTHLY") {
      const passed =
        (date.getUTCFullYear() - from.getUTCFullYear()) * 12 +
        date.getUTCMonth() -
        from.getUTCMonth();
      return !(passed % interval) && inMonth(date);
    }
    if (monthDays.length && !inMonth(date)) return false;
    const weekday = date.getUTCDay();
    if (freq === "DAILY")
      return (
        !(((at - start) / DAY_MS) % interval) &&
        (!byDay.length || byDay.some((day) => day.weekday === weekday))
      );
    return (
      !((weekOf(at) - weekOf(start)) % interval) &&
      (byDay.length
        ? byDay.some((day) => day.weekday === weekday)
        : weekday === from.getUTCDay())
    );
  };
  // For COUNT, the occurrences are counted up to the latest day that somebody asked for.
  let left = count ?? Infinity;
  let counted = start - DAY_MS;
  const isCounted = (at: number) => {
    while (count && left && counted < at) {
      counted += DAY_MS;
      if (has(counted)) left--;
    }
    return left > 0 || at <= counted;
  };
  return {
    until: parts.get("UNTIL"),
    unit: monthly
      ? freq === "YEARLY"
        ? ("year" as const)
        : ("month" as const)
      : ("week" as const),
    has: (at: number) => has(at) && isCounted(at),
  };
}

/** The offset of a zone that the file defines, such as the "W. Europe Standard Time" of Outlook. */
function zoneRules(zone: Component, spend: () => void) {
  const changes = zone.parts.map((part) => {
    const start = readWall(
      first(part, "DTSTART") ?? { name: "", params: {}, value: "" },
    ).at;
    const [, sign, hours, minutes] =
      /^([+-])(\d\d)(\d\d)/.exec(first(part, "TZOFFSETTO")?.value ?? "") ?? [];
    if (!sign) throw new EventProblem("Its time zone is not valid.");
    const day = dayAt(dayOf(start));
    const line = first(part, "RRULE");
    const rule = line && ruleOf(line.value, day, spend);
    const last = rule?.until
      ? readWall({ name: "", params: {}, value: rule.until }).at
      : Infinity;
    return {
      day,
      time: start - day,
      offset:
        (sign === "-" ? -1 : 1) *
        (Number(hours) * 60 + Number(minutes)) *
        60_000,
      has: (at: number) => (rule ? at <= last && rule.has(at) : at === day),
    };
  });
  const onsets = new Map<number, { at: number; offset: number }[]>();
  const inYear = (year: number) => {
    let found = onsets.get(year);
    if (!found) {
      found = [];
      for (
        let at = Date.UTC(year, 0, 1);
        at < Date.UTC(year + 1, 0, 1);
        at += DAY_MS
      )
        for (const { has, time, offset } of changes)
          if (has(at)) found.push({ at: at + time, offset });
      onsets.set(year, found);
    }
    return found;
  };
  return (wall: number): number => {
    const year = new Date(wall).getUTCFullYear();
    // A rule of a year that is long over still counts, so the last change of each part is the fallback.
    const latest = [
      ...changes.map(({ day, time, offset }) => ({ at: day + time, offset })),
      ...inYear(year - 1),
      ...inYear(year),
    ]
      .filter(({ at }) => at <= wall)
      .sort((a, b) => a.at - b.at)
      .at(-1);
    return wall - (latest ?? changes[0] ?? { offset: 0 }).offset;
  };
}

/** Google gives the later part of a split series the ID of the first part with the day of the split. */
const SPLIT = /_R(\d{4})(\d\d)(\d\d)(?:T\d{6}Z?)?(?=@|$)/;

/** Read a calendar file. `timeZone` is the zone of the person, for a time that names no zone. Throws `CalendarProblem`. */
export function readCalendar(text: string, timeZone: string): Calendar {
  const parts = parseFile(text);
  let work = 0;
  const spend = (amount = 1) => {
    work += amount;
    if (work > MOST_WORK)
      throw new CalendarProblem("It has more events than the add-on can read.");
  };
  const defined = new Map(
    parts
      .filter(({ name }) => name === "VTIMEZONE")
      .map((part) => [first(part, "TZID")?.value, part]),
  );
  const zones = new Map<string, (wall: number) => number>();
  const instants = new Map<string, number>();
  const instant = ({ at, zone = timeZone }: Wall): number => {
    const wall = `${at} ${zone}`;
    const known = instants.get(wall) ?? instantOf(at, zone);
    instants.set(wall, known);
    return known;
  };
  const instantOf = (at: number, zone: string): number => {
    spend(INSTANT_WORK);
    let read = zones.get(zone);
    if (!read) {
      const own = defined.get(zone);
      const known = (() => {
        try {
          new Intl.DateTimeFormat("en", { timeZone: zone });
          return true;
        } catch {
          return false;
        }
      })();
      if (known)
        read = (wall) =>
          parseTime(new Date(wall).toISOString().slice(0, 19), zone)?.time ??
          Number.NaN;
      else if (own?.parts.length) read = zoneRules(own, spend);
      else throw new EventProblem(`Its time zone ${zone} is not known.`);
      zones.set(zone, read);
    }
    return read(at);
  };

  const groups = Map.groupBy(
    parts.filter(({ name }) => name === "VEVENT"),
    (part) => first(part, "UID")?.value.trim() ?? "",
  );
  const series: Series[] = [];
  const unread: Calendar["unread"][number][] = [];
  for (const [uid, versions] of groups) {
    const event = uid.replace(SPLIT, "");
    const titled =
      versions.find((part) => first(part, "SUMMARY")) ?? versions[0];
    try {
      if (!uid) throw new EventProblem("It has no ID.");
      series.push(readSeries(uid, event, versions, instant, spend));
    } catch (error) {
      if (!(error instanceof EventProblem)) throw error;
      unread.push({
        event,
        title: titled ? titleOf(titled) : "",
        reason: error.message,
      });
    }
  }
  // Nobody knows which occurrences a part that is not read took from the others, so the whole event is not read.
  const unknown = new Set(unread.map(({ event }) => event));
  return { series: series.filter(({ event }) => !unknown.has(event)), unread };
}

/** The title of an event as one line. */
function titleOf(part: Component): string {
  const text = (first(part, "SUMMARY")?.value ?? "")
    .replace(TEXT_ESCAPES, (_, sign: string) => (/n/i.test(sign) ? " " : sign))
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim();
  return text || "(No title)";
}

function readSeries(
  uid: string,
  event: string,
  parts: readonly Component[],
  instant: (wall: Wall) => number,
  spend: () => void,
): Series {
  const sequence = (part: Component) =>
    Number(first(part, "SEQUENCE")?.value ?? 0);
  // A file can hold two versions of one event. The one with the higher number is newer.
  const newest = [...parts].sort((a, b) => sequence(a) - sequence(b));
  const master = newest.findLast((part) => !first(part, "RECURRENCE-ID"));
  const moved = newest.filter((part) => first(part, "RECURRENCE-ID"));
  const startOf = (part: Component) => {
    const start = first(part, "DTSTART");
    if (!start) throw new EventProblem("It has no start.");
    return readWall(start);
  };
  const cancelled = (part: Component) =>
    first(part, "STATUS")?.value.trim().toUpperCase() === "CANCELLED";
  const lengthOf = (part: Component) => {
    const start = startOf(part);
    const end = first(part, "DTEND");
    const length = first(part, "DURATION");
    let took = start.allDay ? DAY_MS : 0;
    if (end) {
      const wall = readWall(end);
      took = start.allDay ? wall.at - start.at : instant(wall) - instant(start);
    } else if (length) took = readLength(length.value);
    if (took < 0) throw new EventProblem("It ends before it starts.");
    if (took > 366 * DAY_MS)
      throw new EventProblem("It takes more than a year.");
    return took;
  };
  const occurrence = (
    part: Component,
    start: Wall,
    took: number,
    original: string,
  ): Occurrence => {
    const wall = original || wallText(start);
    const named = { event, original, wall, title: titleOf(part) };
    if (start.allDay)
      return {
        ...named,
        allDay: true,
        from: dayOf(start.at),
        until: dayOf(start.at + Math.max(took, DAY_MS)),
      };
    const at = instant(start);
    return { ...named, allDay: false, start: at, end: at + took };
  };
  // A moved occurrence can name its original start in another zone, so compare instants.
  const mark = (wall: Wall) =>
    wall.allDay ? wallText(wall) : String(instant(wall));
  const changes = new Map(
    moved.map((part) => {
      const original = first(part, "RECURRENCE-ID") as Property;
      if (original.params.RANGE)
        throw new EventProblem("One change covers all later occurrences.");
      const wall = readWall(original);
      return [
        mark(wall),
        {
          part,
          text: wallText(wall),
          start: startOf(part),
          took: lengthOf(part),
        },
      ];
    }),
  );
  const changed = (key: string, text: string) => {
    const change = changes.get(key);
    return change && !cancelled(change.part)
      ? [occurrence(change.part, change.start, change.took, text)]
      : [];
  };

  if (!master)
    return {
      event,
      from: "",
      repeats: true,
      unit: "week",
      planned: () => [],
      occurrences: () =>
        [...changes].flatMap(([key, { text }]) => changed(key, text)),
    };
  const start = startOf(master);
  const took = lengthOf(master);
  const firstDay = dayAt(dayOf(start.at));
  const split = SPLIT.exec(uid);
  const from = split ? split.slice(1, 4).join("-") : "";
  const rules = all(master, "RRULE").map(({ value }) =>
    ruleOf(value, firstDay, spend),
  );
  const listed = (name: string) =>
    all(master, name).flatMap((property) =>
      property.value.split(",").map((value) => ({ ...property, value })),
    );
  const added = Map.groupBy(
    listed("RDATE").map((property) => {
      // One with a length of its own, or on another clock than the start, would get a wrong time.
      const wall = property.value.includes("/")
        ? undefined
        : readWall(property);
      if (wall?.allDay !== start.allDay || wall.zone !== start.zone)
        throw new EventProblem(
          "It has an added day of a kind that is not read.",
        );
      return wall.at;
    }),
    (at) => dayAt(dayOf(at)),
  );
  if (!rules.length && !added.size) {
    // The start is read here, so that an event in an unknown zone is named and not lost.
    const only = occurrence(master, start, took, "");
    return {
      event,
      from,
      repeats: false,
      unit: "week",
      planned: () => [],
      occurrences: () => (cancelled(master) ? [] : [only]),
    };
  }
  const excluded = new Set(listed("EXDATE").map(readWall).map(mark));
  const ends = rules.map(({ until }) => {
    if (!until) return () => false;
    const end = readWall({ name: "", value: until, params: {} });
    return (wall: Wall) =>
      end.allDay || wall.allDay
        ? dayOf(wall.at) > dayOf(end.at)
        : instant(wall) > instant(end);
  });
  instant(start);
  /** The starts on a day: the one of the rules, and each added one. */
  const startsOn = (at: number): Wall[] => {
    const wall = { ...start, at: at + (start.at - firstDay) };
    const ruled =
      at === firstDay ||
      rules.some(({ has }, index) => has(at) && !ends[index]?.(wall));
    const starts = new Set([
      ...(ruled ? [wall.at] : []),
      ...(added.get(at) ?? []),
    ]);
    return [...starts].map((other) => ({ ...start, at: other }));
  };
  return {
    event,
    from,
    repeats: true,
    unit: rules[0]?.unit ?? "week",
    planned: (day) => startsOn(dayAt(day)).map(wallText),
    occurrences(days) {
      if (cancelled(master)) return [];
      const found: Occurrence[] = [];
      const seen = new Set<string>();
      const moves = moved.map((part) =>
        dayOf(readWall(first(part, "RECURRENCE-ID") as Property).at),
      );
      for (const day of new Set([
        ...days,
        ...moves.flatMap((move) => [addDays(move, -1), move, addDays(move, 1)]),
      ]))
        for (const wall of startsOn(dayAt(day))) {
          const key = mark(wall);
          const text = wallText(wall);
          seen.add(key);
          if (changes.has(key)) found.push(...changed(key, text));
          else if (
            !excluded.has(key) &&
            !excluded.has(day) &&
            !Number.isNaN(instant(wall))
          )
            found.push(occurrence(master, wall, took, text));
        }
      for (const [key, { text }] of changes)
        if (!seen.has(key)) found.push(...changed(key, text));
      return found;
    },
  };
}
