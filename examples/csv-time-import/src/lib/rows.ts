import { text } from "@apet97/clockify-addon-sdk/define";
import { MAX_TEXT_LENGTH } from "@apet97/clockify-addon-sdk/ui/blocks";
import { policy } from "@apet97/clockify115-sdk/behavior";
import { inputLimitRefusal } from "@apet97/clockify115-sdk/input-limits";
import { matchByName } from "@apet97/clockify115-sdk/resolve";
import {
  entryLacks,
  type RequiredEntryField,
} from "@apet97/clockify115-sdk/timer";

/** The most data rows in one file. The page shows all rows in one table, and a table shows at most 1000 rows. */
export const MAX_ROWS = policy.addon.csvRows;
/** The rows that the import job writes before it records them and checks for a cancellation. */
export const PAGE_SIZE = policy.addon.csvBatch;

const COLUMNS = [
  "user",
  "project",
  "task",
  "tags",
  "description",
  "start",
  "end",
  "duration",
  "billable",
] as const;
type Column = (typeof COLUMNS)[number];

/** The field of the preview form. The preview action reads the same field from JSON. */
export const PREVIEW_FIELDS = [
  {
    ...text({
      id: "csv",
      name: "CSV text",
      value: "",
      required: true,
      description: `Open the CSV file in a text editor, copy all of its text and paste it here. The page cannot open files. The file can have a maximum of ${MAX_ROWS} rows and ${MAX_TEXT_LENGTH.toLocaleString("en-US")} characters. Use these columns: ${COLUMNS.join(", ")}. A time without an offset is in the time zone of the user.`,
    }),
    multiline: true,
  },
];

/** The time entry that one row creates: the body of timeEntries.createForUser. */
export interface Entry {
  readonly userId: string;
  readonly start: string;
  readonly end: string;
  readonly description?: string;
  readonly projectId?: string;
  readonly taskId?: string;
  readonly tagIds?: readonly string[];
  readonly billable?: boolean;
}

export interface Named {
  readonly id: string;
  readonly name: string;
}

interface User extends Named {
  readonly email: string;
  readonly timeZone: string;
}

/** The Clockify records that a preview resolves names against. */
export interface Directory {
  readonly users: readonly User[];
  readonly projects: readonly Named[];
  readonly tags: readonly Named[];
  /** The active tasks of one project. */
  tasks(projectId: string): Promise<readonly Named[]>;
  readonly required: readonly RequiredEntryField[];
}

/** The records that a valid row maps to, as the preview shows them. */
export interface Mapping {
  readonly user: Named;
  readonly project?: Named;
  readonly task?: Named;
  readonly tags?: readonly Named[];
  readonly start: string;
  readonly end: string;
  readonly billable?: boolean;
}

/** A data row after validation. */
export type ReadRow =
  | {
      readonly row: number;
      readonly outcome: "invalid";
      readonly problem: string;
    }
  | {
      readonly row: number;
      readonly outcome: "pending";
      readonly entry: Entry;
      readonly mapping: Mapping;
    };

/** The column of each header name, or the message that refuses the header. */
export function readHeader(
  header: readonly string[],
): ReadonlyMap<Column, number> | string {
  const columns = new Map<Column, number>();
  for (const [index, name] of header.entries()) {
    const column = COLUMNS.find((known) => known === name.trim().toLowerCase());
    if (!column)
      return `The column "${name.trim()}" is not known. Use these columns: ${COLUMNS.join(", ")}.`;
    if (columns.has(column)) return `The column "${column}" is there twice.`;
    columns.set(column, index);
  }
  for (const column of ["user", "start"] as const)
    if (!columns.has(column)) return `Add the column "${column}".`;
  if (!columns.has("end") && !columns.has("duration"))
    return 'Add the column "end" or the column "duration".';
  return columns;
}

const TIME =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:?\d{2})?$/i;
const CLOCK_DURATION = /^(\d+):([0-5]\d)(?::([0-5]\d))?$/;
const HOURS_DURATION = /^\d+(?:\.\d+)?$/;
const OFFSET_PASSES = 2;
const BILLABLE: Readonly<Record<string, boolean>> = {
  yes: true,
  true: true,
  "1": true,
  no: false,
  false: false,
  "0": false,
};

function wallClock(format: Intl.DateTimeFormat, instant: number): number {
  const parts = format.formatToParts(instant);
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

function zoneOf(timeZone: string): (wall: number) => number | undefined {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  });
  return (wall) => {
    let instant = wall;
    for (let pass = 0; pass < OFFSET_PASSES; pass++)
      instant = wall - (wallClock(format, instant) - instant);
    return wallClock(format, instant) === wall ? instant : undefined;
  };
}

function instantOf(
  text: string,
  zone: (wall: number) => number | undefined,
): number | "format" | "skipped" {
  const match = TIME.exec(text);
  if (!match) return "format";
  // Only the seconds can be missing.
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0] = match
    .slice(1, 7)
    .map((digits: string | undefined) => Number(digits ?? 0));
  const offset = match[7];
  const wall = Date.UTC(year, month - 1, day, hour, minute, second);
  const date = new Date(wall);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day ||
    date.getUTCHours() !== hour ||
    date.getUTCMinutes() !== minute
  )
    return "format";
  if (!offset) return zone(wall) ?? "skipped";
  if (offset.toUpperCase() === "Z") return wall;
  const digits = offset.slice(1).replace(":", "");
  const minutes = Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2));
  return wall - (offset.startsWith("-") ? -minutes : minutes) * 60_000;
}

function durationOf(text: string): number | undefined {
  const clock = CLOCK_DURATION.exec(text);
  const [, hours = 0, minutes = 0, rest = 0] = clock ?? [];
  const seconds = clock
    ? Number(hours) * 3_600 + Number(minutes) * 60 + Number(rest)
    : HOURS_DURATION.test(text)
      ? Math.round(Number(text) * 3_600)
      : 0;
  return seconds > 0 ? seconds * 1_000 : undefined;
}

function iso(instant: number): string {
  return new Date(instant).toISOString().replace(".000Z", "Z");
}

/** The fields that make an entry the same as another: user, start, end, description, project and task. */
export function entryKey(entry: {
  readonly userId: string;
  readonly start: string;
  readonly end: string;
  readonly description?: string | null;
  readonly projectId?: string | null;
  readonly taskId?: string | null;
}): string {
  return JSON.stringify([
    entry.userId,
    Date.parse(entry.start),
    Date.parse(entry.end),
    entry.description ?? "",
    entry.projectId ?? null,
    entry.taskId ?? null,
  ]);
}

function one<T extends Named>(
  items: readonly T[],
  name: string,
  none: string,
  many: string,
  matchKeys?: readonly string[],
): T | string {
  const match = matchByName([...items], name, { matchKeys });
  switch (match.kind) {
    case "one":
      return match.entity;
    case "none":
      return none;
    case "many":
      return many;
  }
}

/** Validate a data row and map its names to Clockify records. A row that repeats an earlier row is not valid. */
export async function readRow(
  row: number,
  cells: readonly string[],
  columns: ReadonlyMap<Column, number>,
  directory: Directory,
  seen: Map<string, number>,
): Promise<ReadRow> {
  if (cells.length !== columns.size)
    return {
      row,
      outcome: "invalid",
      problem: `The row has ${cells.length} columns. The header has ${columns.size}.`,
    };
  const cell = (column: Column) => {
    const index = columns.get(column);
    return index === undefined ? "" : (cells[index] ?? "").trim();
  };
  const problems: string[] = [];
  function pick<T>(value: T | string): T | undefined {
    if (typeof value !== "string") return value;
    problems.push(value);
    return undefined;
  }
  if (!cell("user")) problems.push("Give a user email or name.");
  const user = cell("user")
    ? pick(
        one(
          directory.users,
          cell("user"),
          "No user has this email or name.",
          "More than one user has this name. Use the email.",
          ["email", "name"],
        ),
      )
    : undefined;
  const project = cell("project")
    ? pick(
        one(
          directory.projects,
          cell("project"),
          "No active project has this name.",
          "More than one active project has this name.",
        ),
      )
    : undefined;
  let task: Named | undefined;
  if (cell("task") && !cell("project"))
    problems.push("Give the project of the task.");
  else if (cell("task") && project)
    task = pick(
      one(
        await directory.tasks(project.id),
        cell("task"),
        "The project has no active task with this name.",
        "The project has more than one active task with this name.",
      ),
    );
  const tags = cell("tags")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean)
    .map((name) =>
      pick(
        one(
          directory.tags,
          name,
          `No tag has the name "${name}".`,
          `More than one tag has the name "${name}".`,
        ),
      ),
    )
    .filter((tag) => tag !== undefined);
  const description = cell("description");
  for (const field of entryLacks(directory.required, {
    projectId: cell("project"),
    taskId: cell("task"),
    tagIds: cell("tags") ? [cell("tags")] : [],
    description,
  }))
    problems.push(`The workspace requires a ${field}.`);
  const zone = zoneOf(user?.timeZone ?? "UTC");
  const start = instantOf(cell("start"), zone);
  const end = cell("end") ? instantOf(cell("end"), zone) : undefined;
  const duration = cell("duration") ? durationOf(cell("duration")) : undefined;
  if (start === "format") problems.push("Write the start as YYYY-MM-DD HH:MM.");
  if (end === "format") problems.push("Write the end as YYYY-MM-DD HH:MM.");
  if (start === "skipped" || end === "skipped")
    problems.push("This time does not exist in the time zone of the user.");
  if (cell("duration") && duration === undefined)
    problems.push("Write the duration as H:MM or as hours, for example 1.5.");
  if (!cell("end") && !cell("duration"))
    problems.push("Give an end or a duration.");
  const billable = cell("billable")
    ? BILLABLE[cell("billable").toLowerCase()]
    : undefined;
  if (cell("billable") && billable === undefined)
    problems.push("Write billable as yes or no.");
  let finish: number | undefined;
  if (typeof start === "number" && typeof end !== "string") {
    finish = end ?? (duration === undefined ? undefined : start + duration);
    if (finish !== undefined && finish <= start)
      problems.push("The end must be after the start.");
    else if (finish !== undefined && Number.isNaN(new Date(finish).getTime()))
      problems.push("The duration is too long.");
    else if (
      end !== undefined &&
      duration !== undefined &&
      end - start !== duration
    )
      problems.push("The end and the duration do not agree.");
  }
  if (
    problems.length ||
    !user ||
    typeof start !== "number" ||
    finish === undefined
  )
    return { row, outcome: "invalid", problem: problems.join(" ") };
  const entry: Entry = {
    userId: user.id,
    start: iso(start),
    end: iso(finish),
    ...(description && { description }),
    ...(project && { projectId: project.id }),
    ...(task && { taskId: task.id }),
    ...(tags.length > 0 && { tagIds: tags.map(({ id }) => id) }),
    ...(billable !== undefined && { billable }),
  };
  // Clockify always refuses such an entry, but after the send the job cannot tell its answer from a lost one.
  const refusal = inputLimitRefusal("timeEntries.createForUser", entry);
  if (refusal) return { row, outcome: "invalid", problem: refusal.message };
  const key = entryKey(entry);
  const first = seen.get(key);
  if (first !== undefined)
    return {
      row,
      outcome: "invalid",
      problem: `This row repeats row ${first}.`,
    };
  seen.set(key, row);
  const named = ({ id, name }: Named) => ({ id, name });
  return {
    row,
    outcome: "pending",
    entry,
    mapping: {
      user: named(user),
      ...(project && { project: named(project) }),
      ...(task && { task: named(task) }),
      ...(tags.length > 0 && { tags: tags.map(named) }),
      start: entry.start,
      end: entry.end,
      ...(billable !== undefined && { billable }),
    },
  };
}
