import { deliveredEntry } from "@apet97/clockify-addon-sdk/define";
import { sql, type SqlStatement } from "@apet97/clockify-addon-sdk/stores/sql";
import { classifyClockifyError } from "@apet97/clockify115-sdk/errors";
import type { WebhookHandler } from "../generated/handlers.js";
import {
  database,
  linkClient,
  version,
  type Observed,
} from "../lib/retainers.js";

const OBSERVE = `INSERT INTO entries (workspace_id, entry_id, project_id, state, started_at, seconds, version, source, observed_at)
VALUES (?, ?, ?, ?, ?, ?, ?, 'webhook', ?)
ON CONFLICT (workspace_id, entry_id) DO UPDATE SET project_id = excluded.project_id, state = excluded.state, started_at = excluded.started_at, seconds = excluded.seconds, version = excluded.version, source = excluded.source, observed_at = excluded.observed_at
WHERE (entries.source <> 'webhook' OR entries.observed_at <= excluded.observed_at)`;

type Context = Parameters<WebhookHandler<"webhooks.entries">>[0];

/** What an entry adds now. An entry that Clockify no longer has adds nothing. */
async function observe(ctx: Context): Promise<Observed> {
  const { payload } = ctx;
  const entry = await deliveredEntry(ctx.clockify, ctx);
  if (!entry)
    return {
      state: "deleted",
      projectId: payload.projectId,
      startedAt: Date.parse(payload.timeInterval.start),
      seconds: 0,
    };
  const { start, end } = entry.timeInterval;
  if (!start) throw new TypeError("A time entry lacks its start.");
  const startedAt = Date.parse(start);
  return {
    state: end ? "finished" : "running",
    projectId: entry.projectId ?? null,
    startedAt,
    seconds: end ? Math.round((Date.parse(end) - startedAt) / 1000) : 0,
  };
}

/**
 * The statement that stores the client of the entry's project. The project is always read: the payload and the stored
 * client can both be old, so that they agree does not show that nothing changed. When Clockify refuses the read, the
 * stored client stays.
 */
async function link(ctx: Context, projectId: string): Promise<SqlStatement[]> {
  const readAt = ctx.now();
  try {
    const { clientId } = await ctx.clockify.projects.get({ projectId });
    return [linkClient(ctx.workspaceId, projectId, clientId, readAt)];
  } catch (error) {
    if (classifyClockifyError(error)?.retryable === false) return [];
    throw error;
  }
}

const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const { payload, workspaceId } = ctx;
  const db = database(ctx.db);
  const readAt = ctx.now();
  const entry = await observe(ctx);
  const links =
    entry.state !== "deleted" && entry.projectId
      ? await link(ctx, entry.projectId)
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
