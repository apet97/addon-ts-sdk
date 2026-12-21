import { classifyClockifyError } from "@apet97/clockify115-sdk/errors";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import type { WebhookHandler } from "../generated/handlers.js";

/** Letters, a hyphen and digits, such as abc-123. */
const TICKET_KEY = /\b[A-Za-z]+-\d+\b/g;

/**
 * Read the entry as it is now and write each ticket key in its description in upper case. A repeated or late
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
  const description = entry.description ?? "";
  const upper = description.replace(TICKET_KEY, (key) => key.toUpperCase());
  if (upper === description) return;
  await ctx.clockify.timeEntries.update({
    timeEntryId,
    body: timeEntryUpdate.body(entry, { description: upper }),
  });
};
export default handler;
