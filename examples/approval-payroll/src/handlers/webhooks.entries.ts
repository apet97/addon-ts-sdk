import { deliveredEntry } from "@apet97/clockify-addon-sdk/define";
import type { WebhookHandler } from "../generated/handlers.js";
import { entryChanged } from "../lib/jobs.js";
import { periodOf } from "../lib/periods.js";

/**
 * A new, stopped, changed or deleted entry: check the period that the payload names, then the one in which the entry
 * starts now. The two differ when the entry was moved after Clockify wrote the payload. Each check reads the period
 * from Clockify, so a late deletion changes nothing. The hourly check catches the rest.
 *
 * A split needs no event of its own: Clockify sends TIME_ENTRY_UPDATED for the first part and NEW_TIME_ENTRY for the
 * second, also when a running timer is split. An undo of a deletion sends NEW_TIME_ENTRY with the old ID.
 */
const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const { userId, timeInterval } = ctx.payload;
  const at = Date.parse(timeInterval.start);
  if (!userId || Number.isNaN(at)) return;
  await entryChanged(ctx, periodOf(at), userId);
  const entry = await deliveredEntry(ctx.clockify, ctx);
  if (!entry) return;
  const now = Date.parse(entry.timeInterval.start);
  if (periodOf(now) !== periodOf(at))
    await entryChanged(ctx, periodOf(now), userId);
};
export default handler;
