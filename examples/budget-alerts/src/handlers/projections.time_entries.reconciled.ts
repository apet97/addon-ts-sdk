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
  alerts,
  budgetsOf,
  configOf,
  database,
  evaluate,
  localDay,
  periodOf,
  saveBudgets,
  type Budget,
  type Config,
  type Period,
  type Spent,
} from "../lib/budgets.js";
import { deliverAlerts } from "../lib/jobs.js";

type Handler =
  ProjectionReconciledHandler<"projections.time_entries.reconciled">;
type Context = Parameters<Handler>[0];
type Detailed = Parameters<Context["clockify"]["reports"]["detailed"]>[0];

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
    dateRangeStart: `${period.firstDay}T${String(period.hour).padStart(2, "0")}:00:00.000Z`,
    dateRangeEnd: `${localDay(now, config.timeZone)}T23:59:59.999Z`,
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

/** The entries are right now: take the budgets from the projects, and evaluate each one. */
const handler: Handler = async (ctx) => {
  const db = database(ctx.db);
  const now = ctx.now();
  const { clockify, workspaceId } = ctx;
  const config = await configOf(db, workspaceId);
  const { workspaceSettings } = await clockify.workspaces.get();
  const projects = await listAll(clockify.projects.list, { archived: false });
  const found = budgetsOf(projects, workspaceSettings?.weekStart);
  await saveBudgets(owned(ctx), workspaceId, found);
  // Read every report first: when one fails, each budget keeps the estimate, the reset and the zone of the last run.
  const read = [];
  for (const budget of found) {
    const period = periodOf(budget, config.timeZone, now);
    const spent =
      budget.unit === "money"
        ? await spentIn(ctx, budget, period, config, now)
        : undefined;
    read.push({ budget, period, spent });
  }
  for (const { budget, period, spent } of read)
    await evaluate(owned(ctx), workspaceId, budget, config, period, now, {
      reconciled: true,
      spent,
    });
  await ctx.fencedAtomic([
    sql(
      `DELETE FROM thresholds WHERE workspace_id = ? AND (percent NOT IN (${config.thresholds.map(() => "?").join(", ")}) OR NOT EXISTS (SELECT 1 FROM budgets b WHERE b.workspace_id = thresholds.workspace_id AND b.project_id = thresholds.project_id AND b.unit = thresholds.unit))`,
      [workspaceId, ...config.thresholds],
    ),
  ]);
  if ((await alerts(db, workspaceId, { pending: true, limit: 1 })).length)
    await deliverAlerts(ctx.jobs);
};
export default handler;
