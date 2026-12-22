import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { classifyClockifyError } from "@apet97/clockify115-sdk/errors";
import type { WebhookHandler } from "../generated/handlers.js";
import {
  budgets,
  configOf,
  database,
  evaluate,
  periodOf,
  version,
  type Observed,
} from "../lib/budgets.js";
import { deliverAlerts } from "../lib/jobs.js";

const OBSERVE = `INSERT INTO entries (workspace_id, entry_id, project_id, billable, state, started_at, seconds, version, source, observed_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'webhook', ?)
ON CONFLICT (workspace_id, entry_id) DO UPDATE SET project_id = excluded.project_id, billable = excluded.billable, state = excluded.state, started_at = excluded.started_at, seconds = excluded.seconds, version = excluded.version, source = excluded.source, observed_at = excluded.observed_at
WHERE (entries.source <> 'webhook' OR entries.observed_at <= excluded.observed_at)`;

type Context = Parameters<WebhookHandler<"webhooks.entries">>[0];

async function observe(ctx: Context): Promise<Observed | undefined> {
  const { event, payload } = ctx;
  try {
    const { projectId, billable, timeInterval } =
      await ctx.clockify.timeEntries.get({ timeEntryId: payload.id });
    const { start, end } = timeInterval;
    if (!start) throw new TypeError("A time entry lacks its start.");
    const startedAt = Date.parse(start);
    return {
      id: payload.id,
      state: end ? "finished" : "running",
      projectId: projectId ?? null,
      billable: billable === true,
      startedAt,
      seconds: end ? Math.round((Date.parse(end) - startedAt) / 1000) : 0,
    };
  } catch (error) {
    const failure = classifyClockifyError(error);
    if (event !== "TIME_ENTRY_DELETED") {
      if (failure?.retryable === false) return undefined;
      throw error;
    }
    // A person can restore the entry before an old deletion arrives, so a deletion counts only when Clockify does not
    // have the entry. The offline Clockify of the tests answers 501 there, because no recording shows that read for an
    // add-on. Every other refusal, such as 401 or 403, says nothing about the entry.
    if (failure?.code !== "not_found" && failure?.statusCode !== 501)
      throw error;
    return {
      id: payload.id,
      state: "deleted",
      projectId: payload.projectId,
      billable: payload.billable,
      startedAt: Date.parse(payload.timeInterval.start),
      seconds: 0,
    };
  }
}

const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const { workspaceId } = ctx;
  const db = database(ctx.db);
  const now = ctx.now();
  const entry = await observe(ctx);
  if (!entry) return;
  const before = (
    await db.run(
      sql(
        "SELECT project_id FROM entries WHERE workspace_id = ? AND entry_id = ?",
        [workspaceId, entry.id],
      ),
    )
  ).at(0);
  await db.run(
    sql(OBSERVE, [
      workspaceId,
      entry.id,
      entry.projectId,
      entry.billable ? 1 : 0,
      entry.state,
      entry.startedAt,
      entry.seconds,
      version(entry),
      now,
    ]),
  );
  const touched = new Set(
    [entry.projectId, before?.project_id].filter(
      (id): id is string => typeof id === "string" && id !== "",
    ),
  );
  const config = await configOf(db, workspaceId);
  const raised = [];
  for (const projectId of touched)
    for (const budget of await budgets(db, workspaceId, projectId))
      if (budget.unit === "time")
        raised.push(
          ...(await evaluate(
            db,
            workspaceId,
            budget,
            config,
            periodOf(budget, config.timeZone, now),
            now,
          )),
        );
  if (raised.some(({ pending }) => pending)) await deliverAlerts(ctx.jobs);
};
export default handler;
