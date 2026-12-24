import {
  listAll,
  projectNames,
  userNames,
} from "@apet97/clockify-addon-sdk/define";
import {
  detailedEntries,
  detailedFilter,
  detailedRowId,
  reportTotals,
} from "@apet97/clockify115-sdk/reports";
import type { Context } from "../generated/context.js";
import { subjectOf, type Subject } from "./subjects.js";

/** The hours of one person or one project. */
export interface Line {
  readonly subject: Subject;
  readonly seconds: number;
}

export interface TeamReport {
  readonly people: readonly Line[];
  readonly projects: readonly Line[];
  readonly seconds: number;
}

/** The first and the last calendar day in a time zone. */
export interface Days {
  readonly from: string;
  readonly to: string;
  readonly timeZone: string;
}

type Sums = Map<string | null, number>;
type Clockify = Context["components.report"]["clockify"];

/** How often the page reads a report that people change while it reads. */
const READS = 3;

/**
 * Every row of the report, 200 in each request, or undefined when the report changed between two requests. A saved entry
 * then moves a row to the next page, which counts it twice, and a deleted entry hides one. The rows are right when none
 * comes twice and their number is the one in the totals of the first page.
 */
async function rowsOf(clockify: Clockify, { from, to, timeZone }: Days) {
  let count = 0;
  const rows = await listAll(
    async (request: { page?: number; "page-size"?: number }) => {
      const report = await clockify.reports.detailed({
        dateRangeStart: `${from}T00:00:00.000Z`,
        dateRangeEnd: `${to}T23:59:59.999Z`,
        timeZone,
        rounding: false,
        amountShown: "HIDE_AMOUNT",
        detailedFilter: detailedFilter({
          page: request.page,
          pageSize: request["page-size"],
        }),
      });
      if (request.page === 1)
        count = reportTotals(report).at(0)?.entriesCount ?? 0;
      return detailedEntries(report);
    },
  );
  const right =
    rows.length === count && new Set(rows.map(detailedRowId)).size === count;
  return right ? rows : undefined;
}

/**
 * Add up the working time of everybody that starts on these days. One report holds the entries of all people. Reading
 * them person by person takes a request for each, and Clockify allows 50 a second. Undefined when the report changed
 * during each read.
 */
export async function teamReport(
  clockify: Clockify,
  days: Days,
): Promise<TeamReport | undefined> {
  let rows: Awaited<ReturnType<typeof rowsOf>>;
  for (let read = 0; !rows && read < READS; read++)
    rows = await rowsOf(clockify, days);
  if (!rows) return undefined;
  const people: Sums = new Map();
  const projects: Sums = new Map();
  const add = (sums: Sums, id: string | null, seconds: number) =>
    sums.set(id, (sums.get(id) ?? 0) + seconds);
  let total = 0;
  for (const row of rows) {
    if (row.type !== "REGULAR") continue;
    const seconds = row.timeInterval?.duration ?? 0;
    const project = row.projectId || null;
    total += seconds;
    add(people, row.userId || null, seconds);
    add(projects, project, seconds);
  }
  const users = await userNames(clockify);
  // Clockify's list of people can leave out a limited account. The report still has its name.
  for (const { userId, userName } of rows)
    if (userId && userName && !users.has(userId)) {
      const taken = [...users.values()].includes(userName);
      users.set(userId, taken ? `${userName} (${userId})` : userName);
    }
  const lines = (sums: Sums, names: ReadonlyMap<string, string>) =>
    [...sums].map(([id, seconds]) => ({
      subject: subjectOf(id, names),
      seconds,
    }));
  return {
    // The report has these names too, but only the lists of the workspace show that two people or projects share one.
    people: lines(people, users),
    projects: lines(projects, await projectNames(clockify)),
    seconds: total,
  };
}
