import {
  clockifyErrorDetail,
  isClockifyApiError,
} from "@apet97/clockify115-sdk/errors";
import type { WebhookHandler } from "../generated/handlers.js";
import { entryChanged } from "../lib/jobs.js";
import { periodOf } from "../lib/periods.js";

/** Clockify answers 400 "doesn't belong to Workspace" for an entry ID it does not have, as for a deleted entry. */
const missing = (error: unknown) =>
  isClockifyApiError(error) &&
  (error.statusCode === 404 ||
    (error.statusCode === 400 &&
      clockifyErrorDetail(error).includes("doesn't belong to Workspace")));

/**
 * A new, stopped, changed or deleted entry: check the period that the payload names, then the one in which the entry
 * starts now. The two differ when the entry was moved again: a webhook that arrives while an earlier one for the same
 * entry is handled runs this handler again with the earlier payload. The hourly check catches the rest.
 *
 * A split needs no event of its own: Clockify sends TIME_ENTRY_UPDATED for the first part and NEW_TIME_ENTRY for the
 * second, also when a running timer is split. An undo of a deletion sends NEW_TIME_ENTRY with the old ID.
 */
const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const { id, userId, timeInterval } = ctx.payload;
  const at = Date.parse(timeInterval.start);
  if (!userId || Number.isNaN(at)) return;
  await entryChanged(ctx, periodOf(at), userId);
  if (ctx.event === "TIME_ENTRY_DELETED") return;
  let entry;
  try {
    entry = await ctx.clockify.timeEntries.get({ timeEntryId: id });
  } catch (error) {
    // Deleted since, or too new for Clockify to show it: the payload's period is all there is to check.
    if (missing(error)) return;
    throw error;
  }
  const now = Date.parse(entry.timeInterval.start);
  if (periodOf(now) !== periodOf(at))
    await entryChanged(ctx, periodOf(now), userId);
};
export default handler;
