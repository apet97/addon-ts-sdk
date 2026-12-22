import {
  classifyClockifyError,
  clockifyErrorDetail,
  isClockifyApiError,
} from "@apet97/clockify115-sdk/errors";
import type { WebhookHandler } from "../generated/handlers.js";
import { database, finished, record, remove } from "../lib/ledger.js";

/** Clockify answers 400 "doesn't belong to Workspace" for an entry ID it does not have, as for a deleted entry. */
const missing = (error: unknown) =>
  isClockifyApiError(error) &&
  (error.statusCode === 404 ||
    (error.statusCode === 400 &&
      clockifyErrorDetail(error).includes("doesn't belong to Workspace")));

/** A refusal that a later read would get too. After a deletion it confirms that the entry is gone. */
const refused = (error: unknown) =>
  classifyClockifyError(error)?.retryable === false;

/**
 * Keep the entry as Clockify has it now. The payload only names it: a repeated, late or reordered delivery reads the
 * current entry, and a change back to an earlier length is never mistaken for a repeat. The hourly reconcile repairs a
 * missed delivery.
 */
const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const db = database(ctx.db);
  const { id, userId } = ctx.payload;
  // A person can restore the entry before an old deletion arrives, so a deletion reads the entry too.
  const gone = ctx.event === "TIME_ENTRY_DELETED" ? refused : missing;
  let current;
  try {
    current = await ctx.clockify.timeEntries.get({ timeEntryId: id });
  } catch (error) {
    if (gone(error)) return remove(db, ctx.workspaceId, id);
    throw error;
  }
  const entry = finished({ ...current, id, userId });
  if (entry) await record(db, ctx.workspaceId, entry);
  else await remove(db, ctx.workspaceId, id);
};
export default handler;
