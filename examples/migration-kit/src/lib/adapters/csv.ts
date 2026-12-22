import { parseCsv } from "./csv-text.js";
import {
  digest,
  fold,
  iso,
  validZone,
  wallClock,
  type SourceAdapter,
  type SourceEntry,
  type SourcePerson,
  type SourceProject,
  type SourceSkip,
} from "../source.js";

/** The most data rows in one file. */
export const MAX_CSV_ROWS = 20_000;

const COLUMNS = [
  "id",
  "person",
  "email",
  "project",
  "notes",
  "start",
  "end",
  "duration",
  "billable",
  "billable_rate",
  "cost_rate",
] as const;
type Column = (typeof COLUMNS)[number];

export interface CsvInput {
  readonly csv: string;
  /** Names the source account, so receipts of two different files do not mix. Defaults to "file". */
  readonly account?: string;
  /** The zone of times without an offset. */
  readonly timeZone: string;
}

const TIME =
  /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:?\d{2})?$/i;
const CLOCK = /^(\d+):([0-5]\d)$/;
const HOURS = /^\d+(?:\.\d+)?$/;

function instant(text: string, timeZone: string): number | undefined {
  const match = TIME.exec(text.trim());
  if (!match) return undefined;
  const [, day, hours, minutes, secs, offset] = match as unknown as (
    string | undefined
  )[];
  if (offset) return Date.parse(text.trim().replace(" ", "T"));
  return (
    wallClock(day!, Number(hours) * 60 + Number(minutes), timeZone) +
    Number(secs || 0) * 1_000
  );
}

function duration(text: string): number | undefined {
  const value = text.trim();
  const clock = CLOCK.exec(value);
  if (clock) return (Number(clock[1]) * 60 + Number(clock[2])) * 60_000;
  return HOURS.test(value)
    ? Math.round(Number(value) * 3_600) * 1_000
    : undefined;
}

function rate(text: string): number | undefined | null {
  const value = text.trim();
  if (!value) return undefined;
  return /^\d+(?:\.\d{1,2})?$/.test(value)
    ? Math.round(Number(value) * 100)
    : null;
}

/**
 * The CSV adapter: one file with a header row. It shows what a new source costs: about a hundred lines that turn rows
 * into source entries. Everything else, mapping, receipts, rates, resuming and reconciliation, is the engine's.
 */
export const csvAdapter: SourceAdapter<CsvInput> = {
  source: "csv",
  read(input) {
    const refuse = (message: string) =>
      Promise.resolve({ refused: "FILE_REFUSED", message });
    if (!validZone(input.timeZone))
      return refuse(`The time zone ${input.timeZone} is not known.`);
    const parsed = parseCsv(input.csv);
    if (!parsed.ok)
      return refuse(`Row ${parsed.openRow} has a quote that does not close.`);
    const [header = [], ...records] = parsed.records;
    const columns = new Map<Column, number>();
    for (const [index, name] of header.entries()) {
      const column = COLUMNS.find((known) => known === fold(name));
      if (!column) return refuse(`The column "${name.trim()}" is not known.`);
      columns.set(column, index);
    }
    for (const column of ["person", "start"] as const)
      if (!columns.has(column)) return refuse(`Add the column "${column}".`);
    if (!columns.has("end") && !columns.has("duration"))
      return refuse('Add the column "end" or the column "duration".');
    const data = records
      .map((cells, index) => ({ row: index + 2, cells }))
      .filter(({ cells }) => cells.some((cell) => cell.trim()));
    if (data.length > MAX_CSV_ROWS)
      return refuse(`The file has more than ${MAX_CSV_ROWS} rows.`);
    const people = new Map<string, SourcePerson>();
    const projects = new Map<string, SourceProject>();
    const entries: SourceEntry[] = [];
    const skipped: SourceSkip[] = [];
    const rowOfId = new Map<string, { row: number; content: string }>();
    for (const { row, cells } of data) {
      const cell = (column: Column) =>
        (columns.has(column)
          ? cells[columns.get(column)!]
          : undefined
        )?.trim() ?? "";
      const content = digest(cells.map((c) => c.trim()));
      const id = cell("id") || `row-${content}`;
      // A row is written once per ID, so a second row under the same ID would be lost.
      const earlier = rowOfId.get(id);
      if (earlier && earlier.content !== content)
        return refuse(
          `Rows ${earlier.row} and ${row} have the same ID ${id}. Give each row its own ID, also across all files of the same list.`,
        );
      rowOfId.set(id, { row, content });
      const skip = (reason: string) => skipped.push({ id, reason });
      const name = cell("person");
      const email = cell("email");
      const start = instant(cell("start"), input.timeZone);
      const end = cell("end")
        ? instant(cell("end"), input.timeZone)
        : start !== undefined && duration(cell("duration")) !== undefined
          ? start + duration(cell("duration"))!
          : undefined;
      const billableRate = rate(cell("billable_rate"));
      const costRate = rate(cell("cost_rate"));
      const billable = fold(cell("billable"));
      if (!name) skip(`Row ${row}: the person is empty.`);
      else if (start === undefined || end === undefined)
        skip(`Row ${row}: the start or the end is not a time.`);
      else if (end <= start) skip(`Row ${row}: a correction (no time).`);
      else if (billableRate === null || costRate === null)
        skip(`Row ${row}: a rate is not an amount.`);
      else if (!["", "yes", "no", "true", "false"].includes(billable))
        skip(`Row ${row}: billable must be yes or no.`);
      else {
        const personId = email ? fold(email) : fold(name);
        if (!people.has(personId))
          people.set(personId, {
            id: personId,
            name,
            ...(email && { email }),
          });
        const projectName = cell("project");
        const projectId = projectName ? fold(projectName) : undefined;
        if (projectId && !projects.has(projectId))
          projects.set(projectId, { id: projectId, name: projectName });
        const notes = cell("notes");
        const wantsBillable = billable === "yes" || billable === "true";
        entries.push({
          id,
          personId,
          ...(projectId && { projectId }),
          ...(notes && { notes }),
          date: cell("start").slice(0, 10),
          start: iso(start),
          end: iso(end),
          billable: wantsBillable && billableRate !== undefined,
          ...(billableRate !== undefined && {
            billableRateCents: billableRate,
          }),
          ...(costRate !== undefined && { costRateCents: costRate }),
        });
      }
    }
    return Promise.resolve({
      source: "csv",
      accountId: input.account?.trim() || "file",
      people: [...people.values()],
      projects: [...projects.values()],
      entries,
      skipped,
    });
  },
};
