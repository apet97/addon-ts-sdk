import { deliveredEntry } from "@apet97/clockify-addon-sdk/define";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import type { WebhookHandler } from "../generated/handlers.js";

const PLACEHOLDERS = new Set(["-", ".", "todo", "tbd", "n/a"]);

/**
 * Read the entry as it is now and replace a placeholder description. A repeated delivery finds a real
 * description and writes nothing. A failed write fails the delivery, which Clockify sends again.
 */
const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const timeEntryId = ctx.payload.id;
  const entry = await deliveredEntry(ctx.clockify, ctx);
  if (!entry) return;
  if (!PLACEHOLDERS.has((entry.description ?? "").trim().toLowerCase())) return;
  await ctx.clockify.timeEntries.update({
    timeEntryId,
    body: timeEntryUpdate.body(entry, {
      description: ctx.settings.defaultDescription,
    }),
  });
};
export default handler;
