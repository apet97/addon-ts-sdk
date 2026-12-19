import type { WebhookHandler } from "../generated/handlers.js";
import { database, finished, record, remove } from "../lib/ledger.js";

/** Apply each entry change from its payload. The SDK delivers each event once, and the hourly reconcile repairs a missed one. */
const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const db = database(ctx.db);
  const { event, payload } = ctx;
  if (event === "TIME_ENTRY_DELETED")
    return remove(db, ctx.workspaceId, payload.id);
  const entry = finished(payload);
  if (entry) await record(db, ctx.workspaceId, entry);
  else await remove(db, ctx.workspaceId, payload.id);
};
export default handler;
