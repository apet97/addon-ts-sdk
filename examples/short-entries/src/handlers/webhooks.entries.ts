import { deliveredEntry } from "@apet97/clockify-addon-sdk/define";
import type { WebhookHandler } from "../generated/handlers.js";
import { database, forget, record } from "../lib/short.js";

/**
 * Keep the length of each finished entry as Clockify has it now. The payload only names the entry: a repeated,
 * late or reordered delivery reads the current entry, and a change back to an earlier length is never mistaken
 * for a repeat.
 */
const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const db = database(ctx.db);
  const { id } = ctx.payload;
  const entry = await deliveredEntry(ctx.clockify, ctx);
  if (entry) await record(db, ctx.workspaceId, { ...entry, id });
  else await forget(db, ctx.workspaceId, id);
};
export default handler;
