import { writeOnce } from "@apet97/clockify-addon-sdk/define";
import { classifyClockifyError } from "@apet97/clockify115-sdk/errors";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import type { WebhookHandler } from "../generated/handlers.js";

const PREFIX = "[LONG] ";

const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const { id, timeInterval } = ctx.payload;
  if (!timeInterval.end) return;
  const hours =
    (Date.parse(timeInterval.end) - Date.parse(timeInterval.start)) / 3_600_000;
  if (hours < Number(ctx.settings.thresholdHours)) return;
  // The entry is read again: the delivery can be older than the entry, and the update must send every
  // field that Clockify would otherwise reset.
  let current;
  try {
    current = await ctx.clockify.timeEntries.get({ timeEntryId: id });
  } catch (error) {
    // Somebody deleted the entry before this delivery arrived.
    if (classifyClockifyError(error)?.code === "not_found") return;
    throw error;
  }
  const description = current.description ?? "";
  if (description.startsWith(PREFIX) || !current.timeInterval.end) return;
  await writeOnce(() =>
    ctx.clockify.timeEntries.update({
      timeEntryId: id,
      body: timeEntryUpdate.body(current, {
        description: PREFIX + description,
      }),
    }),
  );
};
export default handler;
