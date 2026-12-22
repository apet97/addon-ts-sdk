import type { WebhookHandler } from "../generated/handlers.js";
import { count, database, forget } from "../lib/counts.js";

/** Keep one row for each created entry, a started timer included, until it is deleted. A repeated delivery changes nothing. */
const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const db = database(ctx.db);
  if (ctx.event === "TIME_ENTRY_DELETED")
    return forget(db, ctx.workspaceId, ctx.payload.id);
  await count(db, ctx.workspaceId, ctx.payload.id, ctx.payload.userId);
};
export default handler;
