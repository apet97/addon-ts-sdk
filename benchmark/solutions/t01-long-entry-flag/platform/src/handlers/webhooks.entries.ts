import type { WebhookHandler } from "../generated/handlers.js";

const PREFIX = "[LONG] ";

const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const { id, timeInterval } = ctx.payload;
  if (!timeInterval?.end) return;
  const hours =
    (Date.parse(timeInterval.end) - Date.parse(timeInterval.start)) / 3_600_000;
  if (hours < Number(ctx.settings.thresholdHours)) return;
  const current = await ctx.clockify.timeEntries.get({ timeEntryId: id });
  const description = current.description ?? "";
  if (description.startsWith(PREFIX) || !current.timeInterval.end) return;
  await ctx.clockify.timeEntries.update({
    timeEntryId: id,
    start: current.timeInterval.start,
    end: current.timeInterval.end,
    billable: current.billable,
    description: PREFIX + description,
  });
};
export default handler;
