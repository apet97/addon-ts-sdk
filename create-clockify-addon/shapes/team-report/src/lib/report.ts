import { listAll, userNames } from "@apet97/clockify-addon-sdk/define";
import {
  detailedEntries,
  detailedFilter,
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

/**
 * Add up the working time of everybody that starts on these days. One report holds the entries of all people, 200 in
 * each request. Reading them person by person takes a request for each, and Clockify allows 50 a second.
 */
export async function teamReport(
  clockify: Context["components.report"]["clockify"],
  { from, to, timeZone }: Days,
): Promise<TeamReport> {
  const rows = await listAll(
    async (request: { page?: number; "page-size"?: number }) =>
      detailedEntries(
        await clockify.reports.detailed({
          dateRangeStart: `${from}T00:00:00.000Z`,
          dateRangeEnd: `${to}T23:59:59.999Z`,
          timeZone,
          rounding: false,
          amountShown: "HIDE_AMOUNT",
          detailedFilter: detailedFilter({
            page: request.page,
            pageSize: request["page-size"],
          }),
        }),
      ),
  );
  const people: Sums = new Map();
  const projects: Sums = new Map();
  const projectNames = new Map<string, string>();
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
    if (project && row.projectName) projectNames.set(project, row.projectName);
  }
  const lines = (sums: Sums, names: ReadonlyMap<string, string>) =>
    [...sums].map(([id, seconds]) => ({
      subject: subjectOf(id, names),
      seconds,
    }));
  return {
    // The report has these names too, but only userNames keeps two people with one name apart.
    people: lines(people, await userNames(clockify)),
    projects: lines(projects, projectNames),
    seconds: total,
  };
}
