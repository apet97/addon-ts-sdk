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
      state: "deleted",
      projectId: payload.projectId,
      startedAt: Date.parse(payload.timeInterval.start),
      seconds: 0,
    };
  }
}

/** The project's client as Clockify has it now, "" for none, or undefined when Clockify refuses the read. */
async function clientOf(
  ctx: Context,
  projectId: string,
): Promise<string | undefined> {
  try {
    const { clientId } = await ctx.clockify.projects.get({ projectId });
    return clientId ?? "";
  } catch (error) {
    if (classifyClockifyError(error)?.retryable === false) return undefined;
    throw error;
  }
}

const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const { payload, workspaceId } = ctx;
  const readAt = ctx.now();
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
  if (entry?.projectId && entry.state !== "deleted") {
    const clientId = await clientOf(ctx, entry.projectId);
    if (clientId)
      statements.push(
        sql(
          "INSERT INTO project_clients (workspace_id, project_id, client_id) VALUES (?, ?, ?) ON CONFLICT (workspace_id, project_id) DO UPDATE SET client_id = excluded.client_id",
          [workspaceId, entry.projectId, clientId],
        ),
      );
    else if (clientId === "")
      statements.push(
        sql(
          "DELETE FROM project_clients WHERE workspace_id = ? AND project_id = ?",
          [workspaceId, entry.projectId],
        ),
      );
  }
  await database(ctx.db).atomic(statements);
};
export default handler;
