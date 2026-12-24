import {
  sql,
  sqlInt,
  sqlOptionalText,
  sqlText,
  type SqlDatabase,
  type SqlRow,
  type SqlStatement,
} from "@apet97/clockify-addon-sdk/stores/sql";
import { minorToMajor, minorUnits } from "@apet97/clockify115-sdk/domain";
import type { Column } from "@apet97/clockify-addon-sdk/ui/blocks";
import { projections } from "../generated/projections.js";
import { PERIOD_LABELS, ROLLOVER_LABELS } from "./forms.js";
import {
  counted,
  dayBefore,
  pace,
  standing,
  type Calendar,
  type Pace,
  type Period,
  type Retainer,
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

/**
 * The last reconciliation: when it ran, how many entries it corrected in the workspace, and the retainer's amount in the
 * period from `firstDay` to before `endDay`.
 */
export type Reconciliation =
  | { readonly kind: "never" }
  | {
      readonly kind: "done";
      readonly at: number;
      readonly corrected: number;
      readonly amount: ReportedAmount;
      readonly firstDay: string;
      readonly endDay: string;
    };

/** A saved retainer and its last reconciliation. */
export interface Saved extends Retainer {
  readonly target: Target & {
    readonly name: string;
    /** The name and kind for a page, with the ID when another retainer has the same ones. */
    readonly label: string;
  };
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

/** Require the SQL store that the spec declares. */
export function database(db: SqlDatabase | undefined): SqlDatabase {
  if (!db) throw new Error("This add-on needs its SQL store.");
  return db;
}

/**
 * Store the client of a project as a read at `observedAt` returned it. An older read changes nothing. A project without
 * a client keeps its row, with an empty client, so that the time of the read is known.
 */
export function linkClient(
  workspaceId: string,
  projectId: string,
  clientId: string | null | undefined,
  observedAt: number,
): SqlStatement {
  return sql(
    "INSERT INTO project_clients (workspace_id, project_id, client_id, observed_at) VALUES (?, ?, ?, ?) ON CONFLICT (workspace_id, project_id) DO UPDATE SET client_id = excluded.client_id, observed_at = excluded.observed_at WHERE project_clients.observed_at <= excluded.observed_at",
    [workspaceId, projectId, clientId ?? "", observedAt],
  );
}

/** The projects whose entries a retainer counts. */
async function projectsOf(
  db: SqlDatabase,
  workspaceId: string,
  target: Target,
): Promise<string[]> {
  if (target.kind === "project") return [target.id];
  const rows = await db.run(
    sql(
      "SELECT project_id FROM project_clients WHERE workspace_id = ? AND client_id = ?",
      [workspaceId, target.id],
    ),
  );
  return rows.map((row) => sqlText(row.project_id, "project_id"));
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
    firstDay: sqlText(row.first_day, "first_day"),
    endDay: sqlText(row.end_day, "end_day"),
  };
}

/** All retainers of a workspace, by name. */
export async function retainers(
  db: SqlDatabase,
  workspaceId: string,
): Promise<Saved[]> {
  const rows = await db.run(
    sql(
      "SELECT r.target_kind, r.target_id, r.target_name, r.budget_seconds, r.amount_minor, r.currency, r.period_kind, r.period_days, r.start_day, r.time_zone, r.rollover, c.reconciled_at, c.corrected, c.amounts, c.amount_minor AS reported_minor, c.currency AS reported_currency, c.first_day, c.end_day, COUNT(*) OVER (PARTITION BY r.target_kind, r.target_name) AS same_name FROM retainers r LEFT JOIN reconciliations c ON c.workspace_id = r.workspace_id AND c.target_kind = r.target_kind AND c.target_id = r.target_id WHERE r.workspace_id = ? ORDER BY r.target_name, r.target_id",
      [workspaceId],
    ),
  );
  return rows.map((row) => {
    const currency = sqlOptionalText(row.currency, "currency");
    const kind =
      sqlText(row.target_kind, "target_kind") === "client"
        ? "client"
        : "project";
    const id = sqlText(row.target_id, "target_id");
    const name = sqlText(row.target_name, "target_name");
    const label = `${name} (${kind})`;
    return {
      target: {
        kind,
        id,
        name,
        label:
          sqlInt(row.same_name, "same_name") > 1 ? `${label}, ID ${id}` : label,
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
      const projectId = await projectsOf(db, workspaceId, retainer.target);
      const count = async (window: Window) =>
        (
          await projections.time_entries.rows(
            { db, workspaceId },
            {
              startedFrom: window.start,
              startedBefore: window.end,
              where: { projectId },
            },
          )
        ).reduce((sum, row) => sum + counted(row, calendar.rounding, now), 0);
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

/**
 * The amount used in the current period against the retainer's amount, or why the add-on cannot show it. Empty without an
 * amount.
 */
export function amountText(summary: Summary): string {
  const { amount, reconciliation } = summary.retainer;
  if (!amount) return "";
  if (summary.kind === "upcoming") return `${money(amount)} budget.`;
  if (reconciliation.kind === "never")
    return `${money(amount)} budget. Used amount after the first reconciliation.`;
  const { period } = summary;
  if (
    reconciliation.firstDay !== period.firstDay ||
    reconciliation.endDay !== period.endDay
  )
    return `${money(amount)} budget. Used amount after the next reconciliation.`;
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

const active =
  (show: (summary: Extract<Summary, { kind: "active" }>) => string) =>
  (summary: Summary) => (summary.kind === "active" ? show(summary) : "");

/** Table columns for the current period of each retainer. `detailed` adds the period, carry, amount and reconciliation. */
export function summaryColumns(detailed: boolean): Column<Summary>[] {
  const columns: Column<Summary>[] = [
    {
      label: "Retainer",
      value: ({ retainer: { target } }) => target.label,
      rowHeader: true,
    },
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
          `${period.firstDay} to ${dayBefore(period.endDay)} (${period.timeZone})`,
      ),
    },
    {
      label: "Carried over",
      value: active(({ carried }) => (carried ? hours(carried) : "")),
    },
    { label: "Amount", value: amountText },
    {
      label: "Reconciled",
      value: ({ retainer: { reconciliation } }) =>
        reconciliation.kind === "done"
          ? `${new Date(reconciliation.at).toISOString().slice(0, 16).replace("T", " ")} UTC: ${reconciliation.corrected} corrected in the workspace`
          : "Not yet",
    },
  ];
}

/** Table columns for the saved settings of each retainer. */
export const retainerColumns: readonly Column<Saved>[] = [
  {
    label: "Retainer",
    value: ({ target }) => target.label,
    rowHeader: true,
  },
  { label: "Hours", value: ({ budgetSeconds }) => hours(budgetSeconds) },
  {
    label: "Period",
    value: ({ period }) =>
      period.kind === "days"
        ? `${period.days} days`
        : PERIOD_LABELS[period.kind],
  },
  { label: "Start day", value: ({ startDay }) => startDay },
  { label: "Time zone", value: ({ timeZone }) => timeZone },
  { label: "Unused hours", value: ({ rollover }) => ROLLOVER_LABELS[rollover] },
  { label: "Amount", value: ({ amount }) => (amount ? money(amount) : "") },
];
