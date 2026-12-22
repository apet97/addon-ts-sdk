import {
  deliveredEntry,
  hoursToMilliseconds,
} from "@apet97/clockify-addon-sdk/define";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import type { WebhookHandler } from "../generated/handlers.js";

/**
 * Read the entry as it is now and end it the maximum number of hours after its start when it is longer. A repeated or late
 * delivery finds nothing to change. A failed write fails the delivery, which Clockify sends again.
 */
const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const timeEntryId = ctx.payload.id;
  const entry = await deliveredEntry(ctx.clockify, ctx);
  if (!entry) return;
  const { start, end } = entry.timeInterval;
  const longest = hoursToMilliseconds(ctx.settings.maxHours);
  if (!end || !(longest > 0)) return;
  if (Date.parse(end) - Date.parse(start) <= longest) return;
  await ctx.clockify.timeEntries.update({
    timeEntryId,
    body: timeEntryUpdate.body(entry, {
      end: new Date(Date.parse(start) + longest).toISOString(),
    }),
  });
};
export default handler;
