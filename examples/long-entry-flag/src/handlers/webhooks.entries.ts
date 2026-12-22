import {
  clockifyErrorDetail,
  isClockifyApiError,
} from "@apet97/clockify115-sdk/errors";
import { policy } from "@apet97/clockify115-sdk/behavior";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import { resendRefusedWrite } from "@apet97/clockify115-sdk/write-outcome";
import type { WebhookHandler } from "../generated/handlers.js";
import { TAG, database, forget, isLong, remember } from "../lib/flags.js";

type Context = Parameters<WebhookHandler<"webhooks.entries">>[0];

/** Clockify answers 400 "doesn't belong to Workspace" for an entry ID it does not have, as for a deleted entry. */
const missing = (error: unknown) =>
  isClockifyApiError(error) &&
  (error.statusCode === 404 ||
    (error.statusCode === 400 &&
      clockifyErrorDetail(error).includes("doesn't belong to Workspace")));

/**
 * The offline Clockify of the tests answers 501 to the read of a deleted entry, because no recording shows that read for
 * an add-on. Every other refusal, such as 401 or 403, says nothing about the entry.
 */
const unrecorded = (error: unknown) =>
  isClockifyApiError(error) && error.statusCode === 501;

/** The ID of the workspace's long-entry tag, created when it does not exist yet. */
async function tagId(ctx: Context, deadline: number): Promise<string> {
  const find = async () =>
    (
      await ctx.clockify.tags.list({ name: TAG, "strict-name-search": true })
    ).find((tag) => tag.name === TAG)?.id;
  const found = await find();
  if (found) return found;
  try {
    // Clockify's own rate-limit refusal applied nothing, so a write here is sent again after a pause, at most 10 times
    // and never past the delivery's deadline; a write still refused then fails the delivery, which Clockify redelivers.
    const created = await resendRefusedWrite(
      () => ctx.clockify.tags.create({ name: TAG }),
      { deadline },
    );
    if (created.id) return created.id;
  } catch (error) {
    // Another delivery may have created it first, or the create may have applied without an answer: read it back.
    const again = await find();
    if (again) return again;
    throw error;
  }
  const again = await find();
  if (!again)
    throw new Error(`The ${TAG} tag was not found after it was created.`);
  return again;
}

/**
 * Read the entry as it is now. A finished entry longer than the threshold carries the long-entry tag and is listed;
 * any other entry does not carry it and is not listed. A repeated or late delivery finds nothing to change.
 */
const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  // The add-on's attempt limit (addon.deadline) bounds every resend after Clockify's own 429.
  // raw-clock: the Clockify SDK compares this deadline with the real clock
  const deadline = Date.now() + policy.addon.deadline;
  const db = database(ctx.db);
  // A person can restore the entry before an old deletion arrives, so a deletion reads the entry too.
  let entry;
  try {
    entry = await ctx.clockify.timeEntries.get({ timeEntryId: ctx.payload.id });
  } catch (error) {
    const deleted = ctx.event === "TIME_ENTRY_DELETED";
    if (missing(error) || (deleted && unrecorded(error)))
      return forget(db, ctx.workspaceId, ctx.payload.id);
    throw error;
  }
  const long = isLong(entry, ctx.settings.thresholdHours);
  const tags = entry.tagIds ?? [];
  const known = long || tags.length ? await tagId(ctx, deadline) : undefined;
  const tagged = known !== undefined && tags.includes(known);
  if (long !== tagged) {
    const tagIds = long ? [...tags, known!] : tags.filter((id) => id !== known);
    const update = {
      timeEntryId: entry.id!,
      body: timeEntryUpdate.body(entry, { tagIds }),
    };
    entry = await resendRefusedWrite(
      () => ctx.clockify.timeEntries.update(update),
      { deadline },
    );
  }
  if (long)
    await remember(db, ctx.workspaceId, {
      ...entry,
      id: entry.id!,
      userId: entry.userId!,
    });
  else await forget(db, ctx.workspaceId, ctx.payload.id);
};
export default handler;
