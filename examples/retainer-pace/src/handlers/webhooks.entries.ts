import {
  sql,
  type SqlDatabase,
  type SqlStatement,
} from "@apet97/clockify-addon-sdk/stores/sql";
import { classifyClockifyError } from "@apet97/clockify115-sdk/errors";
import type { WebhookHandler } from "../generated/handlers.js";
import { database, version, type Observed } from "../lib/retainers.js";

const OBSERVE = `INSERT INTO entries (workspace_id, entry_id, project_id, state, started_at, seconds, version, source, observed_at)
VALUES (?, ?, ?, ?, ?, ?, ?, 'webhook', ?)
ON CONFLICT (workspace_id, entry_id) DO UPDATE SET project_id = excluded.project_id, state = excluded.state, started_at = excluded.started_at, seconds = excluded.seconds, version = excluded.version, source = excluded.source, observed_at = excluded.observed_at
WHERE (entries.source <> 'webhook' OR entries.observed_at <= excluded.observed_at)`;

type Context = Parameters<WebhookHandler<"webhooks.entries">>[0];

/** What Clockify returns, or undefined when it refuses the read. A rate limit or a failure of Clockify throws. */
async function read<T>(answer: PromiseLike<T>): Promise<T | undefined> {
  try {
    return await answer;
  } catch (error) {
    if (classifyClockifyError(error)?.retryable === false) return;
    throw error;
  }
}

async function observe(ctx: Context): Promise<Observed | undefined> {
  const { event, payload } = ctx;
  if (event === "TIME_ENTRY_DELETED")
    return {
      state: "deleted",
      projectId: payload.projectId,
      startedAt: Date.parse(payload.timeInterval.start),
      seconds: 0,
    };
  const found = await read(
    ctx.clockify.timeEntries.get({ timeEntryId: payload.id }),
  );
  if (!found) return;
  const { start, end } = found.timeInterval;
  if (!start) throw new TypeError("A time entry lacks its start.");
  const startedAt = Date.parse(start);
  return {
    state: end ? "finished" : "running",
    projectId: found.projectId ?? null,
    startedAt,
    seconds: end ? Math.round((Date.parse(end) - startedAt) / 1000) : 0,
  };
}

/**
 * The statements that store the client of the entry's project. The payload can describe another project or an older
 * client, so it only shows that nothing changed. In every other case the project is read.
 */
async function link(
  ctx: Context,
  db: SqlDatabase,
  projectId: string,
): Promise<SqlStatement[]> {
  const { payload, workspaceId } = ctx;
  if (payload.projectId === projectId && payload.project) {
    const stored = await db.run(
      sql(
        "SELECT client_id FROM project_clients WHERE workspace_id = ? AND project_id = ?",
        [workspaceId, projectId],
      ),
    );
    if ((stored.at(0)?.client_id ?? "") === (payload.project.clientId ?? ""))
      return [];
  }
  const project = await read(ctx.clockify.projects.get({ projectId }));
  if (!project) return [];
  return [
    project.clientId
      ? sql(
          "INSERT INTO project_clients (workspace_id, project_id, client_id) VALUES (?, ?, ?) ON CONFLICT (workspace_id, project_id) DO UPDATE SET client_id = excluded.client_id",
          [workspaceId, projectId, project.clientId],
        )
      : sql(
          "DELETE FROM project_clients WHERE workspace_id = ? AND project_id = ?",
          [workspaceId, projectId],
        ),
  ];
}

const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const { payload, workspaceId } = ctx;
  const db = database(ctx.db);
  const readAt = ctx.now();
  const entry = await observe(ctx);
  if (!entry) return;
  const links =
    entry.state !== "deleted" && entry.projectId
      ? await link(ctx, db, entry.projectId)
      : [];
  await db.atomic([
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
    ...links,
  ]);
};
export default handler;
