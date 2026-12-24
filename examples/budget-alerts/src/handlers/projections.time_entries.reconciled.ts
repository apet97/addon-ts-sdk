import { listAll } from "@apet97/clockify-addon-sdk/define";
import { sql, type SqlDatabase } from "@apet97/clockify-addon-sdk/stores/sql";
import { roundMinorUnits } from "@apet97/clockify115-sdk/domain";
import { reportAmounts } from "@apet97/clockify115-sdk/report-query";
import {
  detailedFilter,
  HIDE_AMOUNT,
  reportTotals,
  runTimeReport,
} from "@apet97/clockify115-sdk/reports";
import type { ProjectionReconciledHandler } from "../generated/handlers.js";
import {
  budgetsOf,
  configOf,
  database,
  dropLate,
  duePeriods,
  evaluate,
  openAlert,
  saveBudgets,
  takeLate,
  type Budget,
  type Check,
  type Config,
  type Period,
  type Spent,
} from "../lib/budgets.js";
import { signingSecret } from "../lib/delivery.js";
import { deliverAlerts } from "../lib/jobs.js";

type Handler =
  ProjectionReconciledHandler<"projections.time_entries.reconciled">;
type Context = Parameters<Handler>[0];
type Detailed = Parameters<Context["clockify"]["reports"]["detailed"]>[0];

/**
 * The report's bounds of a period, as a clock in the zone shows them: up to now, or to the end of the period. A report
 * has the amounts of entries that are planned for later too, and those do not count yet.
 */
function bounds(
  { firstDay, nextDay, hour }: Period,
  timeZone: string,
  now: number,
) {
  const at = (day: string) =>
    `${day}T${String(hour).padStart(2, "0")}:00:00.000Z`;
  const clock = new Date(now).toLocaleString("sv-SE", { timeZone });
  const present = `${clock.replace(" ", "T")}.999Z`;
  const last =
    nextDay === null
      ? present
      : new Date(Date.parse(at(nextDay)) - 1).toISOString();
  return {
    dateRangeStart: at(firstDay),
    dateRangeEnd: last < present ? last : present,
  };
}

function request(
  budget: Budget,
  period: Period,
  config: Config,
  now: number,
  hidden: boolean,
): Detailed {
  return {
    ...(hidden && ({ amountShown: HIDE_AMOUNT } as const)),
    detailedFilter: detailedFilter({ page: 1, pageSize: 1 }),
    ...bounds(period, config.timeZone, now),
    timeZone: config.timeZone,
    rounding: false,
    projects: { ids: [budget.projectId], contains: "CONTAINS" as const },
  };
}

/** The helper sends a second request with hidden amounts after a 403. Each request needs the job's ownership. */
function detailed(ctx: Context, sent: Detailed) {
  return runTimeReport(sent, async (attempt) => {
    await ctx.fence();
    return ctx.clockify.reports.detailed(attempt);
  });
}

/** The store for this run's writes: each statement commits only in a transaction that checks the job's ownership. */
function owned(ctx: Context): SqlDatabase {
  return {
    dialect: database(ctx.db).dialect,
    run: async (statement) => (await ctx.fencedAtomic([statement]))[0] ?? [],
    atomic: (statements) => ctx.fencedAtomic(statements),
  };
}

const entriesIn = (data: Parameters<typeof reportTotals>[0]) =>
  reportTotals(data).at(0)?.entriesCount ?? 0;

async function spentIn(
  ctx: Context,
  budget: Budget,
  period: Period,
  config: Config,
  now: number,
): Promise<Spent> {
  const counted = await detailed(
    ctx,
    request(budget, period, config, now, true),
  );
  if (!entriesIn(counted.data))
    return { kind: "known", minor: 0, currency: null };
  const run = await detailed(ctx, request(budget, period, config, now, false));
  if (run.amountsHidden) return { kind: "hidden" };
  const { byCurrency, mixed, unknown } = reportAmounts(reportTotals(run.data));
  if (mixed || unknown.length || byCurrency.length > 1)
    return { kind: "mixed" };
  const only = byCurrency.at(0);
  const earned = only?.amounts.EARNED ?? only?.amounts.TOTAL;
  return only && earned !== undefined
    ? { kind: "known", minor: roundMinorUnits(earned), currency: only.currency }
    : { kind: "known", minor: 0, currency: null };
}

/** The entries are right now: take the budgets from the projects, and evaluate each one in each period that is due. */
const handler: Handler = async (ctx) => {
  const db = database(ctx.db);
  const now = ctx.now();
  const { clockify, workspaceId } = ctx;
  // The plain text of release 1 leaves the table in the first hourly run, also when no alert goes out.
  await signingSecret(ctx);
  const config = await configOf(db, workspaceId);
  const { workspaceSettings } = await clockify.workspaces.get();
  const projects = await listAll(clockify.projects.list, { archived: false });
  const found = budgetsOf(projects, workspaceSettings?.weekStart);
  await saveBudgets(owned(ctx), workspaceId, found);
  const late = await takeLate(owned(ctx), workspaceId);
  // Read every report first: when one fails, each budget keeps the estimate, the reset and the zone of the last run.
  const read = [];
  for (const budget of found) {
    const checks: Check[] = [];
    for (const period of await duePeriods(
      db,
      workspaceId,
      budget,
      config.timeZone,
      now,
      late.get(budget.projectId) ?? [],
    ))
      checks.push(
        budget.unit === "money"
          ? { period, spent: await spentIn(ctx, budget, period, config, now) }
          : { period },
      );
    read.push({ budget, checks });
  }
  for (const { budget, checks } of read)
    await evaluate(owned(ctx), workspaceId, budget, config, checks, now, {
      reconciled: true,
    });
  await ctx.fencedAtomic([
    dropLate(workspaceId),
    sql(
      `DELETE FROM thresholds WHERE workspace_id = ? AND (percent NOT IN (${config.thresholds.map(() => "?").join(", ")}) OR NOT EXISTS (SELECT 1 FROM budgets b WHERE b.workspace_id = thresholds.workspace_id AND b.project_id = thresholds.project_id AND b.unit = thresholds.unit))`,
      [workspaceId, ...config.thresholds],
    ),
  ]);
  if (await openAlert(db, workspaceId)) await deliverAlerts(ctx.jobs);
};
export default handler;
