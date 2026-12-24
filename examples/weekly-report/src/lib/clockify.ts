import {
  classifyClockifyFailure,
  type ClockifyFailure,
} from "@apet97/clockify-addon-sdk/clockify115";
import { policy } from "@apet97/clockify115-sdk/behavior";
import { iterPages } from "@apet97/clockify115-sdk/iter";
import {
  detailedAmount,
  detailedEntries,
  detailedFilter,
  reportTotals,
  runTimeReport,
} from "@apet97/clockify115-sdk/reports";
import type { Context } from "../generated/context.js";
import type { Week } from "./weeks.js";

const PAGE_SIZE = policy.addon.directorySize;
const LIST_PAGES = policy.addon.directoryPages;
const REPORT_PAGES = policy.addon.weeklyPages;
const MAX_ENTRIES = policy.addon.weeklyRows;
const CHANGED = "Clockify changed the report while the add-on read it.";

type Clockify = Context["jobs.report"]["clockify"];
type Fence = () => Promise<unknown>;
type Entry = ReturnType<typeof detailedEntries>[number];
type DetailedRequest = Extract<
  Parameters<Clockify["reports"]["detailed"]>[0],
  { readonly dateRangeStart: string }
>;

interface Paged {
  readonly page?: number;
  readonly "page-size"?: number;
}

/** A problem with a read that the add-on finds itself. A later read can succeed. */
class ReadProblem extends Error {}

/** Why Clockify refused a report: the plan of the workspace, the permissions of the add-on, or a reason it did not give. */
export type Refusal = "plan" | "permission" | "unknown";

/** A read that Clockify refused, or a read that failed and can succeed later. After a 429, `retryAfterMs` is the wait that Clockify asks for. */
export type ReadFailure =
  | { readonly kind: "refused"; readonly refusal: Refusal }
  | {
      readonly kind: "failed";
      readonly problem: string;
      readonly retryAfterMs?: number;
    };

const PROBLEMS: Readonly<
  Record<Exclude<ClockifyFailure["kind"], "forbidden" | "restricted">, string>
> = {
  expired: "Clockify did not accept the credentials of the add-on.",
  "rate-limited": "Clockify received too many requests.",
  incomplete: "Clockify sent an incomplete answer.",
  unavailable: "Clockify did not answer.",
};

/** Sort the error of a Clockify read. Undefined for an error of the add-on itself. */
export async function readFailure(
  error: unknown,
): Promise<ReadFailure | undefined> {
  if (error instanceof ReadProblem)
    return { kind: "failed", problem: error.message };
  let failure: ClockifyFailure;
  try {
    failure = await classifyClockifyFailure(error);
  } catch {
    return undefined;
  }
  switch (failure.kind) {
    case "forbidden":
      return {
        kind: "refused",
        refusal:
          failure.reason === "plan" || failure.reason === "permission"
            ? failure.reason
            : "unknown",
      };
    case "restricted":
      return { kind: "refused", refusal: "permission" };
    case "rate-limited":
      return {
        kind: "failed",
        problem: PROBLEMS[failure.kind],
        retryAfterMs: failure.retryAfterMs,
      };
    case "expired":
    case "incomplete":
    case "unavailable":
      return { kind: "failed", problem: PROBLEMS[failure.kind] };
  }
}

/** The most items of one list that the add-on reads. */
export const LIST_LIMIT = PAGE_SIZE * LIST_PAGES;

/** The items of a Clockify list. The add-on reads at most 50 pages of 200 items; `complete` is false when the list has more. */
export async function listed<T>(
  list: (request: Paged) => PromiseLike<readonly T[]>,
): Promise<{ items: T[]; complete: boolean }> {
  const items: T[] = [];
  let complete = true;
  for await (const page of iterPages(
    list,
    {},
    {
      pageSize: PAGE_SIZE,
      maxPages: LIST_PAGES,
      onPartialPage: () => {
        throw new ReadProblem(PROBLEMS.incomplete);
      },
      onTruncated: () => {
        complete = false;
      },
    },
  ))
    items.push(...page.items);
  return { items, complete };
}

/** The names of the projects and users of the workspace, by ID. */
export interface Names {
  readonly projects: ReadonlyMap<string, string>;
  readonly users: ReadonlyMap<string, string>;
}

async function namesOf(
  list: (
    request: Paged,
  ) => PromiseLike<readonly { id?: string; name?: string }[]>,
): Promise<ReadonlyMap<string, string>> {
  try {
    return new Map(
      (await listed(list)).items.flatMap(({ id, name }) =>
        id && name ? [[id, name] as const] : [],
      ),
    );
  } catch (error) {
    if ((await readFailure(error))?.kind === "refused") return new Map();
    throw error;
  }
}

/** Read the names of projects and users. When Clockify refuses a list, or for items past the first 10,000 of one, the report shows IDs in place of names. */
export async function readNames(clockify: Clockify): Promise<Names> {
  return {
    projects: await namesOf((request) => clockify.projects.list(request)),
    users: await namesOf((request) =>
      clockify.users.list({
        ...request,
        status: "ALL",
        "include-roles": false,
      }),
    ),
  };
}

/** The billable amount of one row, or no amount when Clockify did not send one. */
export type RowAmount =
  | {
      readonly kind: "known";
      readonly currency: string;
      readonly value: number;
    }
  | { readonly kind: "missing" };

/** One finished time entry of a detailed report. Time is in seconds. */
export interface ReportRow {
  readonly id: string;
  readonly userId: string;
  readonly projectId: string | null;
  readonly seconds: number;
  readonly billable: boolean;
  readonly amount: RowAmount;
}

/** All rows and the totals of the detailed report of one week, and whether Clockify showed amounts to the add-on. */
export interface WeekReport {
  readonly rows: readonly ReportRow[];
  readonly totals: ReturnType<typeof reportTotals>;
  readonly amounts: "shown" | "hidden";
}

function rowOf(entry: Entry): ReportRow {
  const {
    id = entry["_id"],
    userId,
    projectId,
    billable,
    timeInterval,
  } = entry;
  // The exact earned amount. Clockify rounds the amount of each row, so the add-on adds the exact ones and rounds each
  // line once, as Clockify does for its groups.
  const earned = detailedAmount(entry, "EARNED", "EARNED");
  const seconds = timeInterval?.duration;
  if (
    typeof id !== "string" ||
    !userId ||
    typeof billable !== "boolean" ||
    typeof seconds !== "number" ||
    !Number.isSafeInteger(seconds) ||
    seconds < 0
  )
    throw new ReadProblem(
      "Clockify sent a report row that the add-on cannot read.",
    );
  return {
    id,
    userId,
    projectId: projectId || null,
    seconds,
    billable,
    amount:
      earned?.currency !== undefined
        ? { kind: "known", currency: earned.currency, value: earned.value }
        : { kind: "missing" },
  };
}

/**
 * Read every row of the detailed report of one week, page by page. A role that may not see amounts gets the report
 * without them. The rows must match the entry count of the totals, so a report that changes during the read fails.
 */
export async function readWeek(
  clockify: Clockify,
  week: Week,
  projectIds: readonly string[],
  fence: Fence,
): Promise<WeekReport> {
  const request: DetailedRequest = {
    dateRangeStart: `${week.firstDay}T00:00:00.000Z`,
    dateRangeEnd: `${week.lastDay}T23:59:59.999Z`,
    timeZone: week.timeZone,
    rounding: false,
    ...(projectIds.length > 0 && {
      projects: { ids: [...projectIds], contains: "CONTAINS" },
    }),
    detailedFilter: detailedFilter({ page: 1, pageSize: PAGE_SIZE }),
  };
  // The helper sends a second request with hidden amounts after a 403. Each request needs the job's ownership.
  const first = await runTimeReport(request, async (sent) => {
    await fence();
    return clockify.reports.detailed(sent);
  });
  const totals = reportTotals(first.data);
  const expected = totals.at(0)?.entriesCount ?? 0;
  if (expected > MAX_ENTRIES)
    throw new ReadProblem(
      `The week has more than ${MAX_ENTRIES} time entries.`,
    );
  const rows = new Map<string, ReportRow>();
  let data = first.data;
  for (let page = 1; page <= REPORT_PAGES; page++) {
    if (page > 1) {
      await fence();
      const next = {
        ...first.request,
        detailedFilter: detailedFilter({ page, pageSize: PAGE_SIZE }),
      };
      data = await clockify.reports.detailed(next);
    }
    const entries = detailedEntries(data);
    for (const entry of entries) {
      const row = rowOf(entry);
      if (rows.has(row.id)) throw new ReadProblem(CHANGED);
      rows.set(row.id, row);
    }
    if (rows.size >= expected || entries.length < PAGE_SIZE) break;
  }
  if (rows.size !== expected) throw new ReadProblem(CHANGED);
  return {
    rows: [...rows.values()],
    totals,
    amounts: first.amountsHidden ? "hidden" : "shown",
  };
}
