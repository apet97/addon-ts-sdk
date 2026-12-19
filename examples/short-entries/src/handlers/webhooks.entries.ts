import type { WebhookHandler } from "../generated/handlers.js";
import { database, forget, record } from "../lib/short.js";

/** Keep the length of each finished entry. The payload carries everything needed. */
const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const db = database(ctx.db);
  if (ctx.event === "TIME_ENTRY_DELETED")
    return forget(db, ctx.workspaceId, ctx.payload.id);
  await record(db, ctx.workspaceId, ctx.payload);
};
export default handler;
