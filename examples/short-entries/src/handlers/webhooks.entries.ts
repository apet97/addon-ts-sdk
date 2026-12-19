import {
  clockifyErrorDetail,
  isClockifyApiError,
} from "@apet97/clockify115-sdk/errors";
import type { WebhookHandler } from "../generated/handlers.js";
import { database, forget, record } from "../lib/short.js";

/** Clockify answers 400 "doesn't belong to Workspace" for an entry ID it does not have, as for a deleted entry. */
const missing = (error: unknown) =>
  isClockifyApiError(error) &&
  (error.statusCode === 404 ||
    (error.statusCode === 400 &&
      clockifyErrorDetail(error).includes("doesn't belong to Workspace")));

/**
 * Keep the length of each finished entry as Clockify has it now. The payload only names the entry: a repeated,
 * late or reordered delivery reads the current entry, and a change back to an earlier length is never mistaken
 * for a repeat.
 */
const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const db = database(ctx.db);
  if (ctx.event === "TIME_ENTRY_DELETED")
    return forget(db, ctx.workspaceId, ctx.payload.id);
  let entry;
  try {
    entry = await ctx.clockify.timeEntries.get({ timeEntryId: ctx.payload.id });
  } catch (error) {
    if (missing(error)) return forget(db, ctx.workspaceId, ctx.payload.id);
    throw error;
  }
  await record(db, ctx.workspaceId, { ...entry, id: ctx.payload.id });
};
export default handler;
