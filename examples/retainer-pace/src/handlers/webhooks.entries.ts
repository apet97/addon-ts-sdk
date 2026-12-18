import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { classifyClockifyError } from "@apet97/clockify115-sdk/errors";
import type { WebhookHandler } from "../generated/handlers.js";
import { database, version, type Observed } from "../lib/retainers.js";

const OBSERVE = `INSERT INTO entries (workspace_id, entry_id, project_id, state, started_at, seconds, version, source, observed_at)
VALUES (?, ?, ?, ?, ?, ?, ?, 'webhook', ?)
ON CONFLICT (workspace_id, entry_id) DO UPDATE SET project_id = excluded.project_id, state = excluded.state, started_at = excluded.started_at, seconds = excluded.seconds, version = excluded.version, source = excluded.source, observed_at = excluded.observed_at
WHERE (entries.source <> 'webhook' OR entries.observed_at <= excluded.observed_at)`;

type Context = Parameters<WebhookHandler<"webhooks.entries">>[0];

async function observe(ctx: Context): Promise<Observed | undefined> {
  const { event, payload } = ctx;
  if (event === "TIME_ENTRY_DELETED")
    return {
      state: "deleted",
      projectId: payload.projectId,
      startedAt: Date.parse(payload.timeInterval.start),
      seconds: 0,
    };
  try {
    const { projectId, timeInterval } = await ctx.clockify.timeEntries.get({
      timeEntryId: payload.id,
    });
    const { start, end } = timeInterval;
    if (!start) throw new TypeError("A time entry lacks its start.");
    const startedAt = Date.parse(start);
    return {
      state: end ? "finished" : "running",
      projectId: projectId ?? null,
      startedAt,
      seconds: end ? Math.round((Date.parse(end) - startedAt) / 1000) : 0,
    };
  } catch (error) {
    if (classifyClockifyError(error)?.retryable === false) return;
    throw error;
  }
}

const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const { payload, workspaceId } = ctx;
  const readAt = Date.now();
  const entry = await observe(ctx);
  const statements = entry
    ? [
        sql(OBSERVE, [
          workspaceId,
          payload.id,
          entry.projectId,
          entry.state,
          entry.startedAt,
          entry.seconds,
          version(entry),
          readAt,
        ]),
      ]
    : [];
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
