import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { parseDuration } from "@apet97/clockify115-sdk/domain";
import type { WebhookHandler } from "../generated/handlers.js";
import { database, version, type Observed } from "../lib/retainers.js";

const OBSERVE = `INSERT INTO entries (workspace_id, entry_id, project_id, state, started_at, seconds, version, source, observed_at)
VALUES (?, ?, ?, ?, ?, ?, ?, 'webhook', ?)
ON CONFLICT (workspace_id, entry_id) DO UPDATE SET project_id = excluded.project_id, state = excluded.state, started_at = excluded.started_at, seconds = excluded.seconds, version = excluded.version, source = excluded.source, observed_at = excluded.observed_at
WHERE entries.version <> excluded.version AND (? = 1 OR (entries.state <> 'deleted' AND (excluded.state = 'finished' OR entries.state = 'running')))`;

const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const { event, payload, workspaceId } = ctx;
  const { start, end, duration } = payload.timeInterval;
  const state =
    event === "TIME_ENTRY_DELETED"
      ? "deleted"
      : end === null
        ? "running"
        : "finished";
  const entry: Observed = {
    state,
    projectId: payload.projectId,
    startedAt: Date.parse(start),
    seconds: state === "finished" ? parseDuration(duration) : 0,
  };
  const forced =
    event === "TIME_ENTRY_DELETED" || event === "TIME_ENTRY_RESTORED";
  const statements = [
    sql(OBSERVE, [
      workspaceId,
      payload.id,
      entry.projectId,
      entry.state,
      entry.startedAt,
      entry.seconds,
      version(entry),
      Date.now(),
      forced ? 1 : 0,
    ]),
  ];
  const { project } = payload;
  if (payload.projectId && project)
    statements.push(
      project.clientId
        ? sql(
            "INSERT INTO project_clients (workspace_id, project_id, client_id) VALUES (?, ?, ?) ON CONFLICT (workspace_id, project_id) DO UPDATE SET client_id = excluded.client_id",
            [workspaceId, payload.projectId, project.clientId],
          )
        : sql(
            "DELETE FROM project_clients WHERE workspace_id = ? AND project_id = ?",
            [workspaceId, payload.projectId],
          ),
    );
  await database(ctx.db).atomic(statements);
};
export default handler;
