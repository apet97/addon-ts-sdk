import { listAll } from "@apet97/clockify-addon-sdk/define";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { policy } from "@apet97/clockify115-sdk/behavior";
import { roundMinorUnits } from "@apet97/clockify115-sdk/domain";
import { reportAmounts } from "@apet97/clockify115-sdk/report-query";
import {
  detailedFilter,
  reportTotals,
  runTimeReport,
} from "@apet97/clockify115-sdk/reports";
import type { ProjectionReconciledHandler } from "../generated/handlers.js";
import {
  calendarOf,
  dayBefore,
  standing,
  type Window,
} from "../lib/periods.js";
import {
  database,
  linkClient,
  retainers,
  type ReportedAmount,
  type Saved,
} from "../lib/retainers.js";

/** A list can lag behind a change. So the client of a project in the list counts as a read of 15 minutes ago. */
const WEBHOOK_PRECEDENCE_MS = policy.addon.eventPrecedence;

type Handler =
  ProjectionReconciledHandler<"projections.time_entries.reconciled">;
type Context = Parameters<Handler>[0];
type Detailed = Parameters<Context["clockify"]["reports"]["detailed"]>[0];

/** The amount of the period from the detailed report, which knows the rates. */
async function reported(
  ctx: Context,
  { target }: Saved,
  period: Window,
): Promise<ReportedAmount> {
  const filter = { ids: [target.id], contains: "CONTAINS" as const };
  const sent: Detailed = {
    dateRangeStart: `${period.firstDay}T00:00:00.000Z`,
    dateRangeEnd: `${dayBefore(period.endDay)}T23:59:59.999Z`,
    timeZone: period.timeZone,
    rounding: false,
    ...(target.kind === "project" ? { projects: filter } : { clients: filter }),
    detailedFilter: detailedFilter({ page: 1, pageSize: 1 }),
  };
  // The helper sends a second request with hidden amounts after a 403. Each request needs the job's ownership.
  const { data, amountsHidden } = await runTimeReport(sent, async (attempt) => {
    await ctx.fence();
    return ctx.clockify.reports.detailed(attempt);
  });
  const totals = reportTotals(data);
  // Without an entry in the period there is no amount to hide.
  if (amountsHidden && totals.at(0)?.entriesCount) return { kind: "hidden" };
  const { byCurrency, mixed, unknown } = reportAmounts(totals);
  if (mixed || unknown.length || byCurrency.length > 1)
    return { kind: "mixed" };
  const only = byCurrency.at(0);
  const earned = only?.amounts.EARNED ?? only?.amounts.TOTAL;
  return only && earned !== undefined
    ? { kind: "known", minor: roundMinorUnits(earned), currency: only.currency }
    : { kind: "known", minor: 0, currency: "" };
}

/** Take the clients of the projects from Clockify, then the amount of each retainer, the longest unread one first. */
const handler: Handler = async (ctx, { corrected }) => {
  const db = database(ctx.db);
  const now = ctx.now();
  const { clockify, workspaceId } = ctx;
  const { workspaceSettings } = await clockify.workspaces.get();
  const observedAt = now - WEBHOOK_PRECEDENCE_MS;
  const projects = await listAll(clockify.projects.list);
  await ctx.fencedAtomic([
    ...projects.flatMap(({ id, clientId }) =>
      id ? [linkClient(workspaceId, id, clientId, observedAt)] : [],
    ),
    // The projects that the list no longer has.
    sql(
      "DELETE FROM project_clients WHERE workspace_id = ? AND observed_at < ?",
      [workspaceId, observedAt],
    ),
  ]);
  const calendar = calendarOf(workspaceSettings);
  const list = (await retainers(db, workspaceId)).sort(
    (a, b) =>
      (a.reconciliation.kind === "done" ? a.reconciliation.at : 0) -
      (b.reconciliation.kind === "done" ? b.reconciliation.at : 0),
  );
  for (const retainer of list) {
    const where = standing(retainer, calendar, now);
    if (where.kind === "upcoming") continue;
    const amount = await reported(ctx, retainer, where.current);
    await ctx.fencedAtomic([
      sql(
        "INSERT INTO reconciliations (workspace_id, target_kind, target_id, reconciled_at, corrected, amounts, amount_minor, currency, first_day, end_day) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (workspace_id, target_kind, target_id) DO UPDATE SET reconciled_at = excluded.reconciled_at, corrected = excluded.corrected, amounts = excluded.amounts, amount_minor = excluded.amount_minor, currency = excluded.currency, first_day = excluded.first_day, end_day = excluded.end_day",
        [
          workspaceId,
          retainer.target.kind,
          retainer.target.id,
          now,
          corrected,
          amount.kind,
          amount.kind === "known" ? amount.minor : null,
          amount.kind === "known" ? amount.currency : null,
          where.current.firstDay,
          where.current.endDay,
        ],
      ),
    ]);
  }
};
export default handler;
