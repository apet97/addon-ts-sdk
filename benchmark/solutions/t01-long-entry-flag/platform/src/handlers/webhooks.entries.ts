import { writeOnce } from "@apet97/clockify-addon-sdk/define";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import type { WebhookHandler } from "../generated/handlers.js";

const PREFIX = "[LONG] ";

const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const { id, timeInterval } = ctx.payload;
  if (!timeInterval.end) return;
  const hours =
    (Date.parse(timeInterval.end) - Date.parse(timeInterval.start)) / 3_600_000;
  if (hours < Number(ctx.settings.thresholdHours)) return;
  // Each send reads the entry again: the delivery can be older than the entry, a person can edit it while the write
  // waits after a 429, and the update must send every field that Clockify would otherwise reset.
  await writeOnce(
    (current) =>
      ctx.clockify.timeEntries.update({
        timeEntryId: id,
        body: timeEntryUpdate.body(current, {
          description: PREFIX + (current.description ?? ""),
        }),
      }),
    {
      read: async () => {
        const current = await ctx.clockify.timeEntries.get({ timeEntryId: id });
        const flagged = (current.description ?? "").startsWith(PREFIX);
        return flagged || !current.timeInterval.end ? undefined : current;
      },
    },
  );
};
export default handler;
