import {
  sql,
  sqlInt,
  sqlOptionalText,
  sqlText,
  type SqlDatabase,
  type SqlRow,
  type SqlValue,
} from "@apet97/clockify-addon-sdk/stores/sql";
import { minorToMajor, minorUnits } from "@apet97/clockify115-sdk/domain";
import type { Column } from "@apet97/clockify-addon-sdk/ui/blocks";
import {
  counted,
  pace,
  standing,
  type Calendar,
  type Pace,
  type Period,
  type Retainer,
  type Rounding,
  type Window,
} from "./periods.js";

/** The project or client whose time a retainer counts. */
export interface Target {
  readonly kind: "project" | "client";
  readonly id: string;
}

/** An amount in minor units of a currency. */
export interface Money {
  readonly minor: number;
  readonly currency: string;
}

/** What the report said about money in the current period. A role that cannot see rates gets hidden amounts. */
export type ReportedAmount =
  | ({ readonly kind: "known" } & Money)
  | { readonly kind: "hidden" }
  | { readonly kind: "mixed" };

/** The last reconciliation of a retainer with the detailed report. */
export type Reconciliation =
  | { readonly kind: "never" }
  | {
      readonly kind: "done";
      readonly at: number;
      readonly corrected: number;
      readonly amount: ReportedAmount;
    };

/** A saved retainer and its last reconciliation. */
export interface Saved extends Retainer {
  readonly target: Target & { readonly name: string };
  readonly budgetSeconds: number;
  readonly amount: Money | undefined;
  readonly reconciliation: Reconciliation;
}

/** A retainer's use in its current period. Carried seconds are already in the budget. */
export type Summary = { readonly retainer: Saved } & (
  | { readonly kind: "upcoming" }
  | {
      readonly kind: "active";
      readonly period: Window;
      readonly budget: number;
      readonly carried: number;
      readonly used: number;
      readonly pace: Pace;
    }
);

/** One observation of a time entry. A deleted entry keeps its last start, so a late delivery cannot bring it back. */
export interface Observed {
  readonly state: "finished" | "running" | "deleted";
  readonly projectId: string | null;
  readonly startedAt: number;
  readonly seconds: number;
}

/** The fields that change a total. Two observations with one version count the same. */
export function version(entry: Observed): string {
  return [
    entry.state,
    entry.projectId ?? "",
    entry.startedAt,
    entry.seconds,
  ].join("|");
}

/** Require the SQL store that the spec declares. */
export function database(db: SqlDatabase | undefined): SqlDatabase {
  if (!db) throw new Error("This add-on needs its SQL store.");
  return db;
}

/** The SQL condition and parameters that select ledger entries of a target. */
export function inScope(workspaceId: string, target: Target) {
  return target.kind === "project"
    ? { clause: "project_id = ?", params: [target.id] }
    : {
        clause:
          "project_id IN (SELECT project_id FROM project_clients WHERE workspace_id = ? AND client_id = ?)",
        params: [workspaceId, target.id],
      };
}

function period(row: SqlRow): Period {
  const kind = sqlText(row.period_kind, "period_kind");
  if (kind === "days")
    return { kind, days: sqlInt(row.period_days, "period_days") };
  if (kind === "month" || kind === "week") return { kind };
  throw new TypeError(`Unknown period ${kind}.`);
}

function reconciliation(row: SqlRow): Reconciliation {
  if (row.reconciled_at === null) return { kind: "never" };
  const amounts = sqlText(row.amounts, "amounts");
  if (amounts !== "known" && amounts !== "hidden" && amounts !== "mixed")
    throw new TypeError(`Unknown amount state ${amounts}.`);
  return {
    kind: "done",
    at: sqlInt(row.reconciled_at, "reconciled_at"),
    corrected: sqlInt(row.corrected, "corrected"),
    amount:
      amounts === "known"
        ? {
            kind: amounts,
            minor: sqlInt(row.reported_minor, "reported_minor"),
            currency: sqlText(row.reported_currency, "reported_currency"),
          }
        : { kind: amounts },
  };
}

/** All retainers of a workspace, by name. */
export async function retainers(
  db: SqlDatabase,
  workspaceId: string,
): Promise<Saved[]> {
  const rows = await db.run(
    sql(
      "SELECT r.target_kind, r.target_id, r.target_name, r.budget_seconds, r.amount_minor, r.currency, r.period_kind, r.period_days, r.start_day, r.time_zone, r.rollover, c.reconciled_at, c.corrected, c.amounts, c.amount_minor AS reported_minor, c.currency AS reported_currency FROM retainers r LEFT JOIN reconciliations c ON c.workspace_id = r.workspace_id AND c.target_kind = r.target_kind AND c.target_id = r.target_id WHERE r.workspace_id = ? ORDER BY r.target_name, r.target_id",
      [workspaceId],
    ),
  );
  return rows.map((row) => {
    const currency = sqlOptionalText(row.currency, "currency");
    return {
      target: {
        kind:
          sqlText(row.target_kind, "target_kind") === "client"
            ? "client"
            : "project",
        id: sqlText(row.target_id, "target_id"),
        name: sqlText(row.target_name, "target_name"),
      },
      budgetSeconds: sqlInt(row.budget_seconds, "budget_seconds"),
      amount: currency
        ? { minor: sqlInt(row.amount_minor, "amount_minor"), currency }
        : undefined,
      period: period(row),
      startDay: sqlText(row.start_day, "start_day"),
      timeZone: sqlText(row.time_zone, "time_zone"),
      rollover:
        sqlText(row.rollover, "rollover") === "carry" ? "carry" : "none",
      reconciliation: reconciliation(row),
    };
  });
}

async function used(
  db: SqlDatabase,
  workspaceId: string,
  target: Target,
  window: Window,
  rounding: Rounding,
  now: number,
) {
  const scope = inScope(workspaceId, target);
  const params: SqlValue[] = [
    workspaceId,
    window.start,
    window.end,
    ...scope.params,
  ];
  const rows = await db.run(
    sql(
      `SELECT state, started_at, seconds FROM entries WHERE workspace_id = ? AND state <> 'deleted' AND started_at >= ? AND started_at < ? AND ${scope.clause}`,
      params,
    ),
  );
  return rows.reduce(
    (sum, row) =>
      sum +
      counted(
        {
          state:
            sqlText(row.state, "state") === "running" ? "running" : "finished",
          startedAt: sqlInt(row.started_at, "started_at"),
          seconds: sqlInt(row.seconds, "seconds"),
        },
        rounding,
        now,
      ),
    0,
  );
}

/** Each retainer's use, budget and pace at `now`. */
export async function summaries(
  db: SqlDatabase,
  workspaceId: string,
  calendar: Calendar,
  now: number,
): Promise<Summary[]> {
  const list = await retainers(db, workspaceId);
  return Promise.all(
    list.map(async (retainer): Promise<Summary> => {
      const where = standing(retainer, calendar, now);
      if (where.kind === "upcoming") return { retainer, kind: "upcoming" };
      const count = (window: Window) =>
        used(db, workspaceId, retainer.target, window, calendar.rounding, now);
      const usedNow = await count(where.current);
      const carried = where.previous
        ? Math.max(0, retainer.budgetSeconds - (await count(where.previous)))
        : 0;
      const budget = retainer.budgetSeconds + carried;
      return {
        retainer,
        kind: "active",
        period: where.current,
        budget,
        carried,
        used: usedNow,
        pace: pace(where.current, calendar, budget, usedNow, now),
      };
    }),
  );
}

const hours = (seconds: number) => `${(seconds / 3600).toFixed(1)} h`;
const money = ({ minor, currency }: Money) =>
  new Intl.NumberFormat("en", { style: "currency", currency }).format(
    minorToMajor(minorUnits(minor)),
  );

/** The used amount of a retainer against its amount, or why the add-on cannot show it. Empty without an amount. */
export function amountText(retainer: Saved): string {
  const { amount, reconciliation } = retainer;
  if (!amount) return "";
  if (reconciliation.kind === "never")
    return `${money(amount)} budget. Used amount after the first reconciliation.`;
  const reported = reconciliation.amount;
  if (reported.kind === "hidden")
    return `${money(amount)} budget. Clockify hides rates from this add-on.`;
  if (
    reported.kind === "mixed" ||
    (reported.currency !== amount.currency && reported.minor !== 0)
  )
    return `${money(amount)} budget. The report has amounts in another currency.`;
  return `${money({ ...amount, minor: reported.minor })} of ${money(amount)}`;
}

const nameOf = ({ retainer }: Summary) =>
  `${retainer.target.name} (${retainer.target.kind})`;
const active =
  (show: (summary: Extract<Summary, { kind: "active" }>) => string) =>
  (summary: Summary) => (summary.kind === "active" ? show(summary) : "");

/** Table columns for the current period of each retainer. `detailed` adds the period, carry, amount and reconciliation. */
export function summaryColumns(detailed: boolean): Column<Summary>[] {
  const columns: Column<Summary>[] = [
    { label: "Retainer", value: nameOf, rowHeader: true },
    {
      label: "Used",
      value: (summary) =>
        summary.kind === "active"
          ? `${hours(summary.used)} of ${hours(summary.budget)}`
          : `Starts on ${summary.retainer.startDay}`,
    },
    {
      label: "Expected by now",
      value: active(({ pace }) => hours(pace.expected)),
    },
    { label: "Projected", value: active(({ pace }) => hours(pace.projected)) },
    {
      label: "Status",
      value: active(({ pace: { overrun } }) =>
        overrun.kind === "reached"
          ? "Budget reached."
          : overrun.kind === "projected"
            ? `Projected to reach the budget on ${overrun.day}.`
            : "Within budget at this pace.",
      ),
    },
  ];
  if (!detailed) return columns;
  return [
    ...columns,
    {
      label: "Period",
      value: active(
        ({ period }) =>
          `${period.firstDay} to ${period.endDay} (${period.timeZone})`,
      ),
    },
    {
      label: "Carried over",
      value: active(({ carried }) => (carried ? hours(carried) : "")),
    },
    { label: "Amount", value: ({ retainer }) => amountText(retainer) },
    {
      label: "Reconciled",
      value: ({ retainer: { reconciliation } }) =>
        reconciliation.kind === "done"
          ? `${new Date(reconciliation.at).toISOString()}: ${reconciliation.corrected} corrected`
          : "Not yet",
    },
  ];
}

/** Table columns for the saved settings of each retainer. */
export const retainerColumns: readonly Column<Saved>[] = [
  {
    label: "Retainer",
    value: ({ target }) => `${target.name} (${target.kind})`,
    rowHeader: true,
  },
  { label: "ID", value: ({ target }) => target.id },
  { label: "Hours", value: ({ budgetSeconds }) => hours(budgetSeconds) },
  {
    label: "Period",
    value: ({ period }) =>
      period.kind === "days" ? `${period.days} days` : period.kind,
  },
  { label: "Start day", value: ({ startDay }) => startDay },
  { label: "Time zone", value: ({ timeZone }) => timeZone },
  { label: "Unused hours", value: ({ rollover }) => rollover },
  { label: "Amount", value: ({ amount }) => (amount ? money(amount) : "") },
];
