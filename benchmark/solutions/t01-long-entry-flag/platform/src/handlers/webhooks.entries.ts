import {
  deliveredEntry,
  hoursToMilliseconds,
} from "@apet97/clockify-addon-sdk/define";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import type { WebhookHandler } from "../generated/handlers.js";

const PREFIX = "[LONG] ";

/**
 * Read the entry as it is now and put the prefix in front of the description of a long one. A repeated or late
 * delivery finds the prefix and writes nothing. A failed write fails the delivery, which Clockify sends again. With a
 * threshold of 0, which Clockify's form sends for an empty field, no entry is long.
 */
const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const timeEntryId = ctx.payload.id;
  const entry = await deliveredEntry(ctx.clockify, ctx);
  if (!entry) return;
  const { start, end } = entry.timeInterval;
  const threshold = hoursToMilliseconds(ctx.settings.thresholdHours);
  if (!end || !(threshold > 0)) return;
  if (Date.parse(end) - Date.parse(start) < threshold) return;
  const description = entry.description ?? "";
  if (description.startsWith(PREFIX)) return;
  await ctx.clockify.timeEntries.update({
    timeEntryId,
    body: timeEntryUpdate.body(entry, { description: PREFIX + description }),
  });
};
export default handler;
