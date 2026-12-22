import type { WebhookHandler } from "../generated/handlers.js";
import { startRun } from "../lib/start.js";
import { database } from "../lib/store.js";

/**
 * An event only says that something changed. The run reads every project as it is now, so a late, repeated or reordered
 * event does no harm.
 */
const handler: WebhookHandler<"webhooks.changes"> = async (ctx) => {
  await startRun(database(ctx.db), ctx.workspaceId, ctx.jobs);
};
export default handler;
