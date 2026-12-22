import { classifyClockifyError } from "@apet97/clockify115-sdk/errors";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import type { WebhookHandler } from "../generated/handlers.js";

const PLACEHOLDERS = new Set(["-", ".", "todo", "tbd", "n/a"]);

/**
 * Read the entry as it is now and replace a placeholder description. A repeated delivery finds a real
 * description and writes nothing. A failed write fails the delivery, which Clockify sends again.
 */
const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const timeEntryId = ctx.payload.id;
  let entry;
  try {
    entry = await ctx.clockify.timeEntries.get({ timeEntryId });
  } catch (error) {
    // The entry was deleted before this delivery arrived.
    if (classifyClockifyError(error)?.code === "not_found") return;
    throw error;
  }
  if (!PLACEHOLDERS.has((entry.description ?? "").trim().toLowerCase())) return;
  await ctx.clockify.timeEntries.update({
    timeEntryId,
    body: timeEntryUpdate.body(entry, {
      description: ctx.settings.defaultDescription,
    }),
  });
};
export default handler;
