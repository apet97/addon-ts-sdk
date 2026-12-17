import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { parseDuration } from "@apet97/clockify115-sdk/domain";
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
WHERE entries.version <> excluded.version AND (? = 1 OR (entries.state <> 'deleted' AND (excluded.state = 'finished' OR entries.state = 'running')))`;

const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const { event, payload, workspaceId } = ctx;
  const db = database(ctx.db);
  const now = Date.now();
  const { start, end, duration } = payload.timeInterval;
  const state =
    event === "TIME_ENTRY_DELETED"
      ? "deleted"
      : end === null
        ? "running"
        : "finished";
  const entry: Observed = {
    id: payload.id,
    state,
    projectId: payload.projectId,
    billable: payload.billable,
    startedAt: Date.parse(start),
    seconds: state === "finished" ? parseDuration(duration) : 0,
  };
  const before = (
    await db.run(
      sql(
        "SELECT project_id FROM entries WHERE workspace_id = ? AND entry_id = ?",
        [workspaceId, entry.id],
      ),
    )
  ).at(0);
  const forced =
    event === "TIME_ENTRY_DELETED" || event === "TIME_ENTRY_RESTORED";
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
      forced ? 1 : 0,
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
