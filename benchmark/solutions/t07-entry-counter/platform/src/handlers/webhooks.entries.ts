import { deliveredEntry } from "@apet97/clockify-addon-sdk/define";
import type { WebhookHandler } from "../generated/handlers.js";
import { count, database, forget } from "../lib/counts.js";

/**
 * Keep one row for each created entry, a started timer included, until it is deleted. A repeated delivery changes
 * nothing. When a person undoes a deletion, Clockify sends NEW_TIME_ENTRY again, and the entry counts again.
 */
const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const db = database(ctx.db);
  const { id, userId } = ctx.payload;
  // A deletion can arrive after a person undid it, so the entry as Clockify has it now decides.
  if (!(await deliveredEntry(ctx.clockify, ctx)))
    return forget(db, ctx.workspaceId, id);
  if (ctx.event !== "TIME_ENTRY_DELETED")
    await count(db, ctx.workspaceId, id, userId);
};
export default handler;
