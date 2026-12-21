import { classifyClockifyError } from "@apet97/clockify115-sdk/errors";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import type { WebhookHandler } from "../generated/handlers.js";

/**
 * Read the entry as it is now and set its billable flag from a hashtag in its description. A repeated or late
 * delivery finds nothing to change. A failed write fails the delivery, which Clockify sends again.
 */
const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const timeEntryId = ctx.payload.id;
  let entry;
  try {
    entry = await ctx.clockify.timeEntries.get({ timeEntryId });
  } catch (error) {
    // The record was deleted before this delivery arrived.
    if (classifyClockifyError(error)?.code === "not_found") return;
    throw error;
  }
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
