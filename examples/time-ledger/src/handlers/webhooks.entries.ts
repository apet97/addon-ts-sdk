import { deliveredEntry } from "@apet97/clockify-addon-sdk/define";
import type { WebhookHandler } from "../generated/handlers.js";
import { database, finished, record, remove } from "../lib/ledger.js";

/**
 * Keep the entry as Clockify has it now. The payload only names it: a repeated, late or reordered delivery reads the
 * current entry, and a change back to an earlier length is never mistaken for a repeat. The hourly reconcile repairs a
 * missed delivery.
 */
const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const db = database(ctx.db);
  const { id, userId } = ctx.payload;
  const current = await deliveredEntry(ctx.clockify, ctx);
  const entry = current && finished({ ...current, id, userId });
  if (entry) await record(db, ctx.workspaceId, entry);
  else await remove(db, ctx.workspaceId, id);
};
export default handler;
