import {
  sql,
  sqlInt,
  sqlText,
  type SqlDatabase,
  type SqlStatement,
} from "@apet97/clockify-addon-sdk/stores/sql";
import { policy } from "@apet97/clockify115-sdk/behavior";
import { roundMinorUnits } from "@apet97/clockify115-sdk/domain";
import { iterPages, type IterOptions } from "@apet97/clockify115-sdk/iter";
import { reportAmounts } from "@apet97/clockify115-sdk/report-query";
import {
  detailedEntries,
  detailedFilter,
  HIDE_AMOUNT,
  reportTotals,
  runTimeReport,
} from "@apet97/clockify115-sdk/reports";
import type { JobHandler } from "../generated/handlers.js";
import {
  openAlerts,
  budgetsOf,
  configOf,
  database,
  evaluate,
  localDay,
  periodOf,
  saveBudgets,
  version,
  type Budget,
  type Config,
  type Observed,
  type Period,
  type Spent,
} from "../lib/budgets.js";
import { signingSecret } from "../lib/delivery.js";
import { deliverAlerts } from "../lib/jobs.js";

const PAGE_SIZE = policy.addon.directorySize;
const MAX_PAGES = policy.addon.directoryPages;
/** Recompute keeps what a webhook changed in the last 15 minutes, because a report can lag behind a change. */
export const WEBHOOK_PRECEDENCE_MS = policy.addon.eventPrecedence;

const complete: IterOptions = {
  pageSize: PAGE_SIZE,
  maxPages: MAX_PAGES,
  onTruncated: () => {
    throw new Error(`A list has more than ${MAX_PAGES} pages.`);
  },
};

type Context = Parameters<JobHandler<"jobs.recompute">>[0];
type Detailed = Parameters<Context["clockify"]["reports"]["detailed"]>[0];

function request(
  budget: Budget,
  period: Period,
  config: Config,
  now: number,
  page: { readonly page: number; readonly pageSize: number },
  hidden: boolean,
): Detailed {
  return {
    ...(hidden && ({ amountShown: HIDE_AMOUNT } as const)),
    detailedFilter: detailedFilter(page),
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

async function finished(
  ctx: Context,
  budget: Budget,
  period: Period,
  config: Config,
  now: number,
): Promise<Observed[]> {
  const rows: Observed[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const { data } = await detailed(
      ctx,
      request(budget, period, config, now, { page, pageSize: PAGE_SIZE }, true),
    );
    for (const row of detailedEntries(data)) {
      const id = row.id ?? row._id;
      const start = row.timeInterval?.start;
      if (typeof id !== "string" || !start)
        throw new TypeError("A report row lacks its entry ID or start.");
      rows.push({
        id,
        state: "finished",
        projectId: budget.projectId,
        billable: row.billable === true,
        startedAt: Date.parse(start),
        seconds: row.timeInterval?.duration ?? 0,
      });
    }
    if (page * PAGE_SIZE >= entriesIn(data)) return rows;
  }
  throw new Error(`A report has more than ${MAX_PAGES} pages.`);
}

async function spentIn(
  ctx: Context,
  budget: Budget,
  period: Period,
  config: Config,
  now: number,
): Promise<Spent> {
  const first = { page: 1, pageSize: 1 };
  const counted = await detailed(
    ctx,
    request(budget, period, config, now, first, true),
  );
  if (!entriesIn(counted.data))
    return { kind: "known", minor: 0, currency: null };
  const run = await detailed(
    ctx,
    request(budget, period, config, now, first, false),
  );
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

async function reconcile(
  ctx: Context,
  db: SqlDatabase,
  budget: Budget,
  period: Period,
  config: Config,
  running: readonly Observed[],
  now: number,
): Promise<number> {
  const { workspaceId } = ctx;
  const truth = new Map<string, Observed>();
  for (const entry of [
    ...(await finished(ctx, budget, period, config, now)),
    ...running.filter(
      ({ projectId, startedAt }) =>
        projectId === budget.projectId && startedAt >= period.start,
    ),
  ])
    truth.set(entry.id, entry);
  const kept = await db.run(
    sql(
      "SELECT entry_id, state, version, source, observed_at FROM entries WHERE workspace_id = ? AND project_id = ? AND started_at >= ?",
      [workspaceId, budget.projectId, period.start],
    ),
  );
  const ledger = new Map(
    kept.map((row) => [sqlText(row.entry_id, "entry_id"), row]),
  );
  const fresh = (row: (typeof kept)[number]) =>
    row.source === "webhook" &&
    sqlInt(row.observed_at, "observed_at") > now - WEBHOOK_PRECEDENCE_MS;
  const fixes: SqlStatement[] = [];
  for (const entry of truth.values()) {
    if (ledger.get(entry.id)?.version === version(entry)) continue;
    fixes.push(
      sql(
        "INSERT INTO entries (workspace_id, entry_id, project_id, billable, state, started_at, seconds, version, source, observed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'report', ?) ON CONFLICT (workspace_id, entry_id) DO UPDATE SET project_id = excluded.project_id, billable = excluded.billable, state = excluded.state, started_at = excluded.started_at, seconds = excluded.seconds, version = excluded.version, source = excluded.source, observed_at = excluded.observed_at WHERE entries.version <> excluded.version AND (entries.source <> 'webhook' OR entries.observed_at <= ?) RETURNING entry_id",
        [
          workspaceId,
          entry.id,
          entry.projectId,
          entry.billable ? 1 : 0,
          entry.state,
          entry.startedAt,
          entry.seconds,
          version(entry),
          now,
          now - WEBHOOK_PRECEDENCE_MS,
        ],
      ),
    );
  }
  for (const [id, row] of ledger)
    if (row.state !== "deleted" && !truth.has(id) && !fresh(row))
      fixes.push(
        sql(
          "DELETE FROM entries WHERE workspace_id = ? AND entry_id = ? AND version = ? RETURNING entry_id",
          [workspaceId, id, sqlText(row.version, "version")],
        ),
      );
  return (await ctx.fencedAtomic(fixes)).flat().length;
}

const handler: JobHandler<"jobs.recompute"> = async (ctx) => {
  const db = database(ctx.db);
  const now = ctx.now();
  const { clockify, workspaceId } = ctx;
  // The plain text of release 1 leaves the table in the first hourly run, also when no alert goes out.
  await signingSecret(ctx);
  const config = await configOf(db, workspaceId);
  const { workspaceSettings } = await clockify.workspaces.get();
  const projects = [];
  for await (const page of iterPages(
    (sent: Parameters<typeof clockify.projects.list>[0]) =>
      clockify.projects.list(sent),
    { archived: false },
    complete,
  ))
    projects.push(...page.items);
  const found = budgetsOf(projects, workspaceSettings?.weekStart);
  await saveBudgets(owned(ctx), workspaceId, found);
  const running: Observed[] = [];
  for await (const page of iterPages(
    (sent: Parameters<typeof clockify.timeEntries.listInProgress>[0]) =>
      clockify.timeEntries.listInProgress(sent),
    {},
    complete,
  ))
    for (const entry of page.items) {
      const start = entry.timeInterval?.start;
      if (!entry.id || !start)
        throw new TypeError("A running entry lacks its ID or start.");
      running.push({
        id: entry.id,
        state: "running",
        projectId: entry.projectId ?? null,
        billable: entry.billable === true,
        startedAt: Date.parse(start),
        seconds: 0,
      });
    }
  let corrected = 0;
  let raised = 0;
  for (const budget of found) {
    const period = periodOf(budget, config.timeZone, now);
    if (budget.unit === "time")
      corrected += await reconcile(
        ctx,
        db,
        budget,
        period,
        config,
        running,
        now,
      );
    const spent =
      budget.unit === "money"
        ? await spentIn(ctx, budget, period, config, now)
        : undefined;
    raised += (
      await evaluate(owned(ctx), workspaceId, budget, config, period, now, {
        reconciled: true,
        spent,
      })
    ).length;
    if (budget.unit === "time")
      await owned(ctx).run(
        sql(
          "DELETE FROM entries WHERE workspace_id = ? AND project_id = ? AND started_at < ?",
          [workspaceId, budget.projectId, period.start],
        ),
      );
  }
  await ctx.fencedAtomic([
    sql(
      "DELETE FROM entries WHERE workspace_id = ? AND NOT EXISTS (SELECT 1 FROM budgets b WHERE b.workspace_id = entries.workspace_id AND b.project_id = entries.project_id AND b.unit = 'time')",
      [workspaceId],
    ),
    sql(
      `DELETE FROM thresholds WHERE workspace_id = ? AND (percent NOT IN (${config.thresholds.map(() => "?").join(", ")}) OR NOT EXISTS (SELECT 1 FROM budgets b WHERE b.workspace_id = thresholds.workspace_id AND b.project_id = thresholds.project_id AND b.unit = thresholds.unit))`,
      [workspaceId, ...config.thresholds],
    ),
  ]);
  if ((await openAlerts(db, workspaceId, 0, 1)).length)
    await deliverAlerts(ctx.jobs);
  return { budgets: found.length, corrected, raised };
};
export default handler;
