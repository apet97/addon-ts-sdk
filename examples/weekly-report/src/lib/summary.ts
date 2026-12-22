import {
  reportedMinorUnits,
  roundMinorUnits,
} from "@apet97/clockify115-sdk/domain";
import { reportAmounts } from "@apet97/clockify115-sdk/report-query";
import type { Names, ReportRow, WeekReport } from "./clockify.js";
import type { Week, Weekday } from "./weeks.js";

/** Money in minor units of one currency. */
export interface Money {
  readonly currency: string;
  readonly minor: number;
}

/**
 * The billable amount: known in each currency, hidden because the role of the add-on may not see amounts, or unknown
 * because Clockify sent amounts that the add-on cannot read.
 */
export type Amount =
  | { readonly kind: "known"; readonly byCurrency: readonly Money[] }
  | { readonly kind: "hidden" }
  | { readonly kind: "unknown" };

/** What a line counts: a named project or user, one that the add-on could not name, or time without a project. */
export type Subject =
  | { readonly kind: "named"; readonly id: string; readonly name: string }
  | { readonly kind: "unnamed"; readonly id: string }
  | { readonly kind: "none" };

/** Time in seconds and the billable amount of a week, a project or a user. */
export interface Totals {
  readonly seconds: number;
  readonly billableSeconds: number;
  readonly billableAmount: Amount;
}

/** The totals of one project or user. */
export interface Line extends Totals {
  readonly subject: Subject;
}

/** The report of one week. The add-on stores it, and sends it with the report ID as the JSON body. */
export interface Summary {
  readonly workspaceId: string;
  readonly week: Week & { readonly weekStart: Weekday };
  readonly entries: number;
  readonly totals: Totals;
  readonly projects: readonly Line[];
  readonly users: readonly Line[];
}

interface Tally {
  seconds: number;
  billableSeconds: number;
  readonly money: Map<string, number>;
  missing: number;
}

const tally = (): Tally => ({
  seconds: 0,
  billableSeconds: 0,
  money: new Map(),
  missing: 0,
});

function add(into: Tally, row: ReportRow): Tally {
  into.seconds += row.seconds;
  if (row.billable) into.billableSeconds += row.seconds;
  switch (row.amount.kind) {
    case "known": {
      const { currency, value } = row.amount;
      into.money.set(currency, (into.money.get(currency) ?? 0) + value);
      break;
    }
    case "missing":
      into.missing += 1;
      break;
  }
  return into;
}

/** Removes the error of floating-point sums, so that an exact half of a minor unit rounds up. */
const exact = (value: number) => Math.round(value * 1e6) / 1e6;

const money = (currency: string, value: number): Money => ({
  currency,
  minor: roundMinorUnits(reportedMinorUnits(exact(value))),
});

function lineAmount(sums: Tally, amounts: WeekReport["amounts"]): Amount {
  switch (amounts) {
    case "hidden":
      return { kind: "hidden" };
    case "shown":
      return sums.missing > 0
        ? { kind: "unknown" }
        : {
            kind: "known",
            byCurrency: [...sums.money]
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([currency, value]) => money(currency, value)),
          };
  }
}

function totalAmount(report: WeekReport): Amount {
  switch (report.amounts) {
    case "hidden":
      return { kind: "hidden" };
    case "shown": {
      const { byCurrency, unknown } = reportAmounts(report.totals);
      const earned = byCurrency.flatMap(({ currency, amounts }) => {
        const value = amounts.EARNED ?? amounts.TOTAL;
        return value === undefined ? [] : [money(currency, value)];
      });
      return unknown.length > 0 || earned.length !== byCurrency.length
        ? { kind: "unknown" }
        : { kind: "known", byCurrency: earned };
    }
  }
}

/** The text that names a line, for ordering and display. */
export function label(line: Subject, none: string): string {
  switch (line.kind) {
    case "named":
      return line.name;
    case "unnamed":
      return line.id;
    case "none":
      return none;
  }
}

function lines(
  report: WeekReport,
  key: (row: ReportRow) => string | null,
  names: ReadonlyMap<string, string>,
): Line[] {
  const groups = new Map<string | null, Tally>();
  for (const row of report.rows)
    groups.set(key(row), add(groups.get(key(row)) ?? tally(), row));
  return [...groups]
    .map(([id, sums]): Line => {
      const name = id === null ? undefined : names.get(id);
      return {
        subject:
          id === null
            ? { kind: "none" }
            : name === undefined
              ? { kind: "unnamed", id }
              : { kind: "named", id, name },
        seconds: sums.seconds,
        billableSeconds: sums.billableSeconds,
        billableAmount: lineAmount(sums, report.amounts),
      };
    })
    .sort(
      (a, b) =>
        b.seconds - a.seconds ||
        label(a.subject, "").localeCompare(label(b.subject, "")),
    );
}

/** Add up the rows of a week for each project and each user. The billable amount of the week comes from the report totals. */
export function summarize(input: {
  readonly workspaceId: string;
  readonly week: Summary["week"];
  readonly report: WeekReport;
  readonly names: Names;
}): Summary {
  const { report, names } = input;
  const all = report.rows.reduce(add, tally());
  return {
    workspaceId: input.workspaceId,
    week: input.week,
    entries: report.rows.length,
    totals: {
      seconds: all.seconds,
      billableSeconds: all.billableSeconds,
      billableAmount: totalAmount(report),
    },
    projects: lines(report, (row) => row.projectId, names.projects),
    users: lines(report, (row) => row.userId, names.users),
  };
}
