import { deliveredEntry } from "@apet97/clockify-addon-sdk/define";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import type { WebhookHandler } from "../generated/handlers.js";

/**
 * Read the entry as it is now and set its billable flag from a hashtag in its description. A repeated or late
 * delivery finds nothing to change. A failed write fails the delivery, which Clockify sends again.
 */
const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const timeEntryId = ctx.payload.id;
  const entry = await deliveredEntry(ctx.clockify, ctx);
  if (!entry) return;
  const text = (entry.description ?? "").toLowerCase();
  let billable: boolean;
  if (text.includes("#internal")) billable = false;
  else if (text.includes("#billable")) billable = true;
  else return;
  if (entry.billable === billable) return;
  await ctx.clockify.timeEntries.update({
    timeEntryId,
    body: timeEntryUpdate.body(entry, { billable }),
  });
};
export default handler;
