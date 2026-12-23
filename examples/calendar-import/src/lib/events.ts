import { createHash } from "node:crypto";
import {
  clockHourIn,
  dayWindow,
  listAll,
  timeEntriesIn,
  viewerCalendar,
} from "@apet97/clockify-addon-sdk/define";
import { dayIn, localPeriod } from "@apet97/clockify115-sdk/dates";
import { requiredEntryFields } from "@apet97/clockify115-sdk/timer";
import type { Context } from "../generated/context.js";
import {
  addDays,
  CalendarProblem,
  readCalendar,
  type Occurrence,
} from "./ics.js";
import { ownerOf, readWorkday, type Rule } from "./store.js";

export type Ctx =
  | Context["components.calendar"]
  | Context["components.calendar.actions.accept"];

const DAY_MS = 86_400_000;
/** A person waits for the page, so a calendar service gets less time than the 30 seconds of the kit. */
const CALENDAR_MS = 10_000;
const WEEKDAYS = [
  "SUNDAY",
  "MONDAY",
  "TUESDAY",
  "WEDNESDAY",
  "THURSDAY",
  "FRIDAY",
  "SATURDAY",
];
/** Clockify refuses a longer description. */
export const LONGEST_TITLE = 3000;

/** What the add-on writes into an entry. */
export interface Content {
  readonly start: string;
  readonly end: string;
  readonly description: string;
  readonly projectId: string | null;
  readonly taskId: string | null;
  readonly tagIds: readonly string[];
}

export type Span = "day" | "week";
export interface Shown {
  readonly from: string;
  readonly to: string;
  readonly timeZone: string;
}
export const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
/** A hash, so that the database holds no title of an event. */
export const fingerprint = (entry: Content) =>
  hash([
    Date.parse(entry.start),
    Date.parse(entry.end),
    entry.description,
    entry.projectId,
    entry.taskId,
    [...entry.tagIds].sort(),
  ]);

/** An entry as Clockify gives it. A running timer has no end, so it is equal to no event. */
export function contentOf(entry: {
  readonly timeInterval?: {
    readonly start?: string | null;
    readonly end?: string | null;
  } | null;
  readonly description?: string | null;
  readonly projectId?: string | null;
  readonly taskId?: string | null;
  readonly tagIds?: readonly string[] | null;
}): Content {
  return {
    start: entry.timeInterval?.start ?? "",
    end: entry.timeInterval?.end ?? "",
    description: entry.description ?? "",
    projectId: entry.projectId ?? null,
    taskId: entry.taskId ?? null,
    tagIds: entry.tagIds ?? [],
  };
}

/** The entries of the person that start on these days, of every type. */
export async function entriesOn(
  { clockify, userId }: Pick<Ctx, "clockify" | "userId">,
  { from, to, timeZone }: Shown,
) {
  const entries = new Map<string, Content>();
  for await (const entry of timeEntriesIn(
    clockify,
    dayWindow(from, to, timeZone),
    { userId, types: "all" },
  ))
    entries.set(entry.id, contentOf(entry));
  return entries;
}

/** Read the calendar at an address. Throws a CalendarProblem that says what is wrong with the answer. */
export async function fetchCalendar(
  { outside }: Pick<Ctx, "outside">,
  address: string,
  timeZone: string,
) {
  let answer;
  let text;
  try {
    answer = await outside.calendar.fetch(address, {
      headers: { accept: "text/calendar" },
      signal: AbortSignal.timeout(CALENDAR_MS),
    });
    text = await answer.text();
  } catch {
    throw new CalendarProblem(
      "The calendar service did not give a whole answer in time.",
    );
  }
  if (answer.status !== 200)
    throw new CalendarProblem(
      `The calendar service answered with status ${answer.status}.`,
    );
  return readCalendar(text, timeZone);
}

/** What the person's settings and the workspace say. */
export async function readSettings(ctx: Ctx) {
  const [user, workspace, projects, tags, workday] = await Promise.all([
    ctx.clockify.users.getCurrentUser(),
    ctx.clockify.workspaces.get(),
    listAll(ctx.clockify.projects.list, { archived: false }),
    listAll(ctx.clockify.tags.list, { archived: false }),
    readWorkday(ownerOf(ctx)),
  ]);
  const { timeZone, weekStart } = await viewerCalendar(
    { users: { getCurrentUser: () => Promise.resolve(user) } },
    ctx.claims,
  );
  const [, hour = 9, minute = 0] =
    /^([01]\d|2[0-3]):([0-5]\d)/.exec(user.settings?.myStartOfDay ?? "") ?? [];
  return {
    timeZone,
    weekStart,
    projects: new Map(projects.map((project) => [project.id, project])),
    tags: new Map(tags.map((tag) => [tag.id, tag])),
    required: requiredEntryFields(workspace.workspaceSettings),
    startsAt: Number(hour) + Number(minute) / 60,
    workday,
  };
}
export type Settings = Awaited<ReturnType<typeof readSettings>>;

/** The day or the week that the person looks at. */
export const shownDays = (
  day: string,
  period: Span,
  { timeZone, weekStart }: Pick<Settings, "timeZone" | "weekStart">,
): Shown => {
  const { from, through } = localPeriod(day, { timeZone, period, weekStart });
  return { from, to: through, timeZone };
};

/**
 * The rule with the longest keyword that the title has as whole words, in any case. Of two with one length, the first in
 * the alphabet.
 */
export function ruleFor(rules: readonly Rule[], title: string) {
  const words = ` ${wordsOf(title)} `;
  return rules
    .filter(({ keyword }) => words.includes(` ${keyword} `))
    .sort(
      (a, b) =>
        b.keyword.length - a.keyword.length || (a.keyword < b.keyword ? -1 : 1),
    )
    .at(0);
}
/** A text as lower-case words with one space between them. */
export const wordsOf = (text: string) =>
  text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();

interface Time {
  readonly day: string;
  readonly start: string;
  readonly end: string;
}
const wholeSecond = (at: number) =>
  new Date(Math.floor(at / 1000) * 1000).toISOString();

interface Times {
  readonly times: readonly Time[];
  /** The days without an entry, with the reason. `why` is the reason to delete an entry that is there already. */
  readonly none: readonly {
    readonly day: string;
    readonly note: string;
    readonly why?: string;
  }[];
  /** The working day of the person is not read yet, so nobody knows the entries. */
  readonly waits?: boolean;
}

/** The entries that an event stands for, and the days on which it has none, with the reason. */
export function timesOf(
  event: Occurrence,
  { timeZone, startsAt, workday }: Settings,
): Times {
  if (!event.allDay && event.end - event.start <= DAY_MS) {
    const day = dayIn(event.start, timeZone);
    const start = wholeSecond(event.start);
    const end = wholeSecond(event.end);
    return start < end
      ? { times: [{ day, start, end }], none: [] }
      : {
          times: [],
          none: [
            {
              day,
              note: "It has no length, so it gets no entry.",
              why: "The event has no length now.",
            },
          ],
        };
  }
  const { from, until } = event.allDay
    ? event
    : {
        from: dayIn(event.start, timeZone),
        until: addDays(dayIn(event.end - 1, timeZone), 1),
      };
  const times = [];
  const none: Times["none"][number][] = [];
  for (let day = from; day < until; day = addDays(day, 1)) {
    const weekday = WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()] ?? "";
    if (workday?.capacity && workday.days.includes(weekday)) {
      const start = clockHourIn(day, startsAt, timeZone);
      times.push({
        day,
        start,
        end: wholeSecond(Date.parse(start) + workday.capacity),
      });
    } else
      none.push(
        workday
          ? {
              day,
              note: "You do not work on this day, so it gets no entry.",
              why: "The event is still there, but you do not work on this day now.",
            }
          : {
              day,
              note: "The add-on reads your working day now. Open the page again in a minute.",
            },
      );
  }
  return { times, none, waits: !workday };
}
