import { parseTime } from "@apet97/clockify-addon-sdk/define";
import { file } from "@apet97/clockify-addon-sdk/ui/blocks";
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
  file({
    id: "csv",
    name: "CSV file",
    accept: ".csv,text/csv",
    required: true,
    description: `Save the file as UTF-8 text. It can have a maximum of ${MAX_ROWS} rows and about 1 MB. Use these columns: ${COLUMNS.join(", ")}. A time without an offset is in the time zone of the user. A row without a value for billable is billable when its project is.`,
  }),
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
  readonly billable: boolean;
}

export interface Named {
  readonly id: string;
  readonly name: string;
}

interface Project extends Named {
  readonly billable?: boolean;
}

interface User extends Named {
  readonly email: string;
  readonly timeZone: string;
}

/** The Clockify records that a preview resolves names against. */
export interface Directory {
  readonly users: readonly User[];
  readonly projects: readonly Project[];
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
  readonly billable: boolean;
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

const CLOCK_DURATION = /^(\d+):([0-5]\d)(?::([0-5]\d))?$/;
const HOURS_DURATION = /^\d+(?:\.\d+)?$/;
const BILLABLE: Readonly<Record<string, boolean>> = {
  yes: true,
  true: true,
  "1": true,
  no: false,
  false: false,
  "0": false,
};

function durationOf(text: string): number | undefined {
  const clock = CLOCK_DURATION.exec(text);
  const [, hours = 0, minutes = 0, rest = 0] = clock ?? [];
  // hours-fraction: the pattern of a clock duration takes only digits before the colon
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

/** The key of an entry without its end: the same work, also when somebody corrected how long it took. */
export function workKey(entry: Parameters<typeof entryKey>[0]): string {
  return entryKey({ ...entry, end: "" });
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
  const found = cell("tags")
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
  // A cell can name a tag twice.
  const tags = [...new Set(found)];
  const description = cell("description");
  for (const field of entryLacks(directory.required, {
    projectId: cell("project"),
    taskId: cell("task"),
    tagIds: cell("tags") ? [cell("tags")] : [],
    description,
  }))
    problems.push(`The workspace requires a ${field}.`);
  const timeZone = user?.timeZone ?? "UTC";
  const start = parseTime(cell("start"), timeZone);
  const end = cell("end") ? parseTime(cell("end"), timeZone) : undefined;
  const skipped = start?.skipped || end?.skipped;
  const duration = cell("duration") ? durationOf(cell("duration")) : undefined;
  if (!start) problems.push("Write the start as YYYY-MM-DD HH:MM.");
  if (cell("end") && !end) problems.push("Write the end as YYYY-MM-DD HH:MM.");
  if (skipped)
    problems.push("This time does not exist in the time zone of the user.");
  if (cell("duration") && duration === undefined)
    problems.push("Write the duration as H:MM or as hours, for example 1.5.");
  if (!cell("end") && !cell("duration"))
    problems.push("Give an end or a duration.");
  // Clockify makes an entry without this field not billable, also on a billable project. Its web app takes the setting of
  // the project.
  const billable = cell("billable")
    ? BILLABLE[cell("billable").toLowerCase()]
    : (project?.billable ?? false);
  if (billable === undefined) problems.push("Write billable as yes or no.");
  let finish: number | undefined;
  if (start && !skipped && (end || !cell("end"))) {
    finish =
      end?.time ?? (duration === undefined ? undefined : start.time + duration);
    if (finish !== undefined && finish <= start.time)
      problems.push("The end must be after the start.");
    else if (finish !== undefined && Number.isNaN(new Date(finish).getTime()))
      problems.push("The duration is too long.");
    else if (
      end &&
      duration !== undefined &&
      end.time - start.time !== duration
    )
      problems.push("The end and the duration do not agree.");
  }
  if (
    problems.length ||
    !user ||
    !start ||
    finish === undefined ||
    billable === undefined
  )
    return { row, outcome: "invalid", problem: problems.join(" ") };
  const entry: Entry = {
    userId: user.id,
    start: iso(start.time),
    end: iso(finish),
    ...(description && { description }),
    ...(project && { projectId: project.id }),
    ...(task && { taskId: task.id }),
    ...(tags.length > 0 && { tagIds: tags.map(({ id }) => id) }),
    billable,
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
  const other = seen.get(workKey(entry));
  if (other !== undefined)
    return {
      row,
      outcome: "invalid",
      problem: `This row is row ${other} with another end. Keep one of them.`,
    };
  seen.set(key, row);
  seen.set(workKey(entry), row);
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
      billable,
    },
  };
}
