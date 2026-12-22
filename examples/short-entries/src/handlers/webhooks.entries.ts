import { deliveredEntry } from "@apet97/clockify-addon-sdk/define";
import type { WebhookHandler } from "../generated/handlers.js";
import { database, forget, record } from "../lib/short.js";

/**
 * Keep the length of the entry as Clockify has it now. The payload only names the entry and its person, so a repeated,
 * late or reordered delivery, a deletion too, keeps the current entry.
 */
const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const db = database(ctx.db);
  const { id, user } = ctx.payload;
  const entry = await deliveredEntry(ctx.clockify, ctx);
  if (entry) await record(db, ctx.workspaceId, { ...entry, id }, user?.name);
  else await forget(db, ctx.workspaceId, id);
};
export default handler;
