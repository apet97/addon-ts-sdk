import type { WebhookHandler } from "../generated/handlers.js";
import { count, database, forget } from "../lib/counts.js";

/** Keep one row for each created entry until it is deleted. A repeated delivery changes nothing. */
const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const db = database(ctx.db);
  // No read: a restored entry is not counted again, so a deletion that arrives late changes nothing.
  if (ctx.event === "TIME_ENTRY_DELETED")
    return forget(db, ctx.workspaceId, ctx.payload.id);
  await count(db, ctx.workspaceId, ctx.payload.id, ctx.payload.userId);
};
export default handler;
