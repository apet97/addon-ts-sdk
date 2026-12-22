import {
  sql,
  sqlInt,
  sqlText,
  type SqlDatabase,
  type SqlStatement,
} from "@apet97/clockify-addon-sdk/stores/sql";
import { policy } from "@apet97/clockify115-sdk/behavior";
import { iterPages, type IterOptions } from "@apet97/clockify115-sdk/iter";
import { reportAmounts } from "@apet97/clockify115-sdk/report-query";
import {
  detailedEntries,
  detailedFilter,
  HIDE_AMOUNT,
  reportTotals,
  runTimeReport,
} from "@apet97/clockify115-sdk/reports";
import { roundMinorUnits } from "@apet97/clockify115-sdk/domain";
import type { JobHandler } from "../generated/handlers.js";
import {
  calendarOf,
  MAX_PERIOD_DAYS,
  standing,
  type Window,
} from "../lib/periods.js";
import {
  database,
  inScope,
  retainers,
  version,
  type Observed,
  type ReportedAmount,
  type Saved,
} from "../lib/retainers.js";

const PAGE_SIZE = policy.addon.directorySize;
const MAX_PAGES = policy.addon.directoryPages;
const DAY_MS = 86_400_000;
/** Reconciliation keeps what a webhook changed in the last 15 minutes, because a report can lag behind a change. */
export const WEBHOOK_PRECEDENCE_MS = policy.addon.eventPrecedence;
const KEEP_ENTRIES_MS = 2 * MAX_PERIOD_DAYS * DAY_MS;

const complete: IterOptions = {
  pageSize: PAGE_SIZE,
  maxPages: MAX_PAGES,
  onTruncated: () => {
    throw new Error(`A list has more than ${MAX_PAGES} pages.`);
  },
};

type Entry = Observed & { readonly id: string };
type Context = Parameters<JobHandler<"jobs.reconcile">>[0];

function reported(
  hidden: boolean,
  totals: ReturnType<typeof reportTotals>,
): ReportedAmount {
  if (hidden) return { kind: "hidden" };
  const { byCurrency, mixed, unknown } = reportAmounts(totals);
  if (mixed || unknown.length || byCurrency.length > 1)
    return { kind: "mixed" };
  const only = byCurrency.at(0);
  const earned = only?.amounts.EARNED ?? only?.amounts.TOTAL;
  return only && earned !== undefined
    ? { kind: "known", minor: roundMinorUnits(earned), currency: only.currency }
    : { kind: "known", minor: 0, currency: "" };
}

async function report(ctx: Context, retainer: Saved, period: Window) {
  const lastDay = new Date(Date.parse(period.endDay) - DAY_MS)
    .toISOString()
    .slice(0, 10);
  const filter = { ids: [retainer.target.id], contains: "CONTAINS" as const };
  const request = (page: number, pageSize: number, hidden: boolean) => ({
    dateRangeStart: `${period.firstDay}T00:00:00.000Z`,
    dateRangeEnd: `${lastDay}T23:59:59.999Z`,
    timeZone: period.timeZone,
    rounding: false,
    ...(retainer.target.kind === "project"
      ? { projects: filter }
      : { clients: filter }),
    ...(hidden && ({ amountShown: HIDE_AMOUNT } as const)),
    detailedFilter: detailedFilter({ page, pageSize }),
  });
  // The helper sends a second request with hidden amounts after a 403. Each request needs the job's ownership.
  const read = (sent: ReturnType<typeof request>) =>
    runTimeReport(sent, async (attempt) => {
      await ctx.fence();
      return ctx.clockify.reports.detailed(attempt);
    });
  const rows: Entry[] = [];
  const clients = new Map<string, string | undefined>();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const { data } = await read(request(page, PAGE_SIZE, true));
    for (const row of detailedEntries(data)) {
      const id = row.id ?? row._id;
      const start = row.timeInterval?.start;
      if (typeof id !== "string" || !row.projectId || !start)
        throw new TypeError("A report row lacks its entry, project or start.");
      clients.set(row.projectId, row.clientId || undefined);
      rows.push({
        id,
        state: row.timeInterval?.end ? "finished" : "running",
        projectId: row.projectId,
        startedAt: Date.parse(start),
        seconds: row.timeInterval?.end ? (row.timeInterval.duration ?? 0) : 0,
      });
    }
    const count = reportTotals(data).at(0)?.entriesCount ?? 0;
    if (page * PAGE_SIZE < count) continue;
    if (!count) return { rows, clients, amount: reported(false, []) };
    const priced = await read(request(1, 1, false));
    return {
      rows,
      clients,
      amount: reported(priced.amountsHidden, reportTotals(priced.data)),
    };
  }
  throw new Error(`A report has more than ${MAX_PAGES} pages.`);
}

async function reconcile(
  ctx: Context,
  db: SqlDatabase,
  retainer: Saved,
  period: Window,
  running: readonly Entry[],
  now: number,
) {
  const { workspaceId } = ctx;
  const found = await report(ctx, retainer, period);
  await ctx.fencedAtomic(
    [...found.clients].map(([projectId, clientId]) =>
      clientId
        ? sql(
            "INSERT INTO project_clients (workspace_id, project_id, client_id) VALUES (?, ?, ?) ON CONFLICT (workspace_id, project_id) DO UPDATE SET client_id = excluded.client_id",
            [workspaceId, projectId, clientId],
          )
        : sql(
            "DELETE FROM project_clients WHERE workspace_id = ? AND project_id = ?",
            [workspaceId, projectId],
          ),
    ),
  );
  const scope = inScope(workspaceId, retainer.target);
  const projects = new Set(
    retainer.target.kind === "project"
      ? [retainer.target.id]
      : (
          await db.run(
            sql(
              "SELECT project_id FROM project_clients WHERE workspace_id = ? AND client_id = ?",
              [workspaceId, retainer.target.id],
            ),
          )
        ).map((row) => sqlText(row.project_id, "project_id")),
  );
  const truth = new Map<string, Entry>();
  for (const entry of [
    ...found.rows,
    ...running.filter(
      (entry) =>
        entry.projectId !== null &&
        projects.has(entry.projectId) &&
        entry.startedAt >= period.start &&
        entry.startedAt < period.end,
    ),
  ])
    truth.set(entry.id, entry);
  const kept = await db.run(
    sql(
      `SELECT entry_id, state, version, source, observed_at FROM entries WHERE workspace_id = ? AND started_at >= ? AND started_at < ? AND ${scope.clause}`,
      [workspaceId, period.start, period.end, ...scope.params],
    ),
  );
  const fresh = (row: (typeof kept)[number]) =>
    row.source === "webhook" &&
    sqlInt(row.observed_at, "observed_at") > now - WEBHOOK_PRECEDENCE_MS;
  const ledger = new Map(
    kept.map((row) => [sqlText(row.entry_id, "entry_id"), row]),
  );
  const fixes: SqlStatement[] = [];
  for (const entry of truth.values()) {
    const row = ledger.get(entry.id);
    if (row?.version === version(entry)) continue;
    fixes.push(
      sql(
        "INSERT INTO entries (workspace_id, entry_id, project_id, state, started_at, seconds, version, source, observed_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'report', ?) ON CONFLICT (workspace_id, entry_id) DO UPDATE SET project_id = excluded.project_id, state = excluded.state, started_at = excluded.started_at, seconds = excluded.seconds, version = excluded.version, source = excluded.source, observed_at = excluded.observed_at WHERE entries.version <> excluded.version AND (entries.source <> 'webhook' OR entries.observed_at <= ?) RETURNING entry_id",
        [
          workspaceId,
          entry.id,
          entry.projectId,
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
  const changed = await ctx.fencedAtomic(fixes);
  return {
    corrected: changed.reduce((sum, rows) => sum + rows.length, 0),
    amount: found.amount,
  };
}

const handler: JobHandler<"jobs.reconcile"> = async (ctx) => {
  const db = database(ctx.db);
  const now = ctx.now();
  const { clockify, workspaceId } = ctx;
  const calendar = calendarOf(
    (await clockify.workspaces.get()).workspaceSettings,
  );
  const running: Entry[] = [];
  for await (const page of iterPages(
    (request: Parameters<typeof clockify.timeEntries.listInProgress>[0]) =>
      clockify.timeEntries.listInProgress(request),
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
        startedAt: Date.parse(start),
        seconds: 0,
      });
    }
  const list = (await retainers(db, workspaceId)).sort(
    (a, b) =>
      (a.reconciliation.kind === "done" ? a.reconciliation.at : 0) -
      (b.reconciliation.kind === "done" ? b.reconciliation.at : 0),
  );
  let corrected = 0;
  for (const retainer of list) {
    const where = standing(retainer, calendar, now);
    if (where.kind === "upcoming") continue;
    const current = await reconcile(
      ctx,
      db,
      retainer,
      where.current,
      running,
      now,
    );
    const previous = where.previous
      ? await reconcile(ctx, db, retainer, where.previous, running, now)
      : { corrected: 0 };
    const fixed = current.corrected + previous.corrected;
    const { amount } = current;
    await ctx.fencedAtomic([
      sql(
        "INSERT INTO reconciliations (workspace_id, target_kind, target_id, reconciled_at, corrected, amounts, amount_minor, currency) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (workspace_id, target_kind, target_id) DO UPDATE SET reconciled_at = excluded.reconciled_at, corrected = excluded.corrected, amounts = excluded.amounts, amount_minor = excluded.amount_minor, currency = excluded.currency",
        [
          workspaceId,
          retainer.target.kind,
          retainer.target.id,
          now,
          fixed,
          amount.kind,
          amount.kind === "known" ? amount.minor : null,
          amount.kind === "known" ? amount.currency : null,
        ],
      ),
    ]);
    corrected += fixed;
  }
  await ctx.fencedAtomic([
    sql("DELETE FROM entries WHERE workspace_id = ? AND started_at < ?", [
      workspaceId,
      now - KEEP_ENTRIES_MS,
    ]),
  ]);
  return { retainers: list.length, corrected };
};
export default handler;
