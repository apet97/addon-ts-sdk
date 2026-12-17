import {
  sql,
  sqlInt,
  sqlText,
  type SqlDatabase,
  type SqlStatement,
} from "@apet97/clockify-addon-sdk/stores/sql";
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
  budgetsOf,
  configOf,
  database,
  evaluate,
  localDay,
  pendingAlerts,
  periodOf,
  saveBudgets,
  version,
  type Budget,
  type Config,
  type Observed,
  type Period,
  type Spent,
} from "../lib/budgets.js";
import { patient } from "../lib/clockify.js";
import { deliverAlerts } from "../lib/jobs.js";

const PAGE_SIZE = 200;
const MAX_PAGES = 50;
/** Recompute keeps what a webhook changed in the last 15 minutes, because a report can lag behind a change. */
export const WEBHOOK_PRECEDENCE_MS = 15 * 60_000;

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

async function detailed(ctx: Context, sent: Detailed) {
  await ctx.fence();
  return runTimeReport(sent, (attempt) =>
    patient(
      () => ctx.clockify.reports.detailed(attempt),
      () => ctx.fence(),
    ),
  );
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
  await ctx.fence();
  return (await db.atomic(fixes)).flat().length;
}

const handler: JobHandler<"jobs.recompute"> = async (ctx) => {
  const db = database(ctx.db);
  const now = Date.now();
  const { clockify, workspaceId } = ctx;
  const fence = () => ctx.fence();
  const config = await configOf(db, workspaceId);
  const { workspaceSettings } = await patient(
    () => clockify.workspaces.get(),
    fence,
  );
  const projects = [];
  for await (const page of iterPages(
    (sent: Parameters<typeof clockify.projects.list>[0]) =>
      patient(() => clockify.projects.list(sent), fence),
    { archived: false },
    complete,
  ))
    projects.push(...page.items);
  const found = budgetsOf(projects, workspaceSettings?.weekStart);
  await saveBudgets(db, workspaceId, found);
  const running: Observed[] = [];
  for await (const page of iterPages(
    (sent: Parameters<typeof clockify.timeEntries.listInProgress>[0]) =>
      patient(() => clockify.timeEntries.listInProgress(sent), fence),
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
  const raised = [];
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
    await ctx.fence();
    raised.push(
      ...(await evaluate(db, workspaceId, budget, config, period, now, spent)),
    );
    if (budget.unit === "time")
      await db.run(
        sql(
          "DELETE FROM entries WHERE workspace_id = ? AND project_id = ? AND started_at < ?",
          [workspaceId, budget.projectId, period.start],
        ),
      );
  }
  await db.atomic([
    sql(
      "DELETE FROM entries WHERE workspace_id = ? AND NOT EXISTS (SELECT 1 FROM budgets b WHERE b.workspace_id = entries.workspace_id AND b.project_id = entries.project_id AND b.unit = 'time')",
      [workspaceId],
    ),
    sql(
      `DELETE FROM thresholds WHERE workspace_id = ? AND (percent NOT IN (${config.thresholds.map(() => "?").join(", ")}) OR NOT EXISTS (SELECT 1 FROM budgets b WHERE b.workspace_id = thresholds.workspace_id AND b.project_id = thresholds.project_id AND b.unit = thresholds.unit))`,
      [workspaceId, ...config.thresholds],
    ),
  ]);
  const pending = await pendingAlerts(db, workspaceId, 1);
  if (pending.length) await deliverAlerts(ctx.jobs);
  return { budgets: found.length, corrected, raised: raised.length };
};
export default handler;
