import { deliveredEntries } from "@apet97/clockify-addon-sdk/define";
import { policy } from "@apet97/clockify115-sdk/behavior";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import { resendRefusedWrite } from "@apet97/clockify115-sdk/write-outcome";
import type { WebhookHandler } from "../generated/handlers.js";
import { TAG, database, forget, isLong, remember } from "../lib/flags.js";

type Context = Parameters<WebhookHandler<"webhooks.entries">>[0];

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

type Entry = Awaited<ReturnType<Context["clockify"]["timeEntries"]["get"]>>;

/** A finished entry longer than the threshold carries the long-entry tag and is listed. Any other entry is neither. */
async function flag(ctx: Context, id: string, entry: Entry, deadline: number) {
  const db = database(ctx.db);
  const long = isLong({ ...entry, id }, ctx.settings.thresholdHours);
  const tags = entry.tagIds ?? [];
  const known = long || tags.length ? await tagId(ctx, deadline) : undefined;
  const tagged = known !== undefined && tags.includes(known);
  let flagged = entry;
  if (long !== tagged) {
    const tagIds = long ? [...tags, known!] : tags.filter((id) => id !== known);
    const update = {
      timeEntryId: id,
      body: timeEntryUpdate.body(entry, { tagIds }),
    };
    flagged = await resendRefusedWrite(
      () => ctx.clockify.timeEntries.update(update),
      { deadline },
    );
  }
  if (long)
    await remember(db, ctx.workspaceId, {
      ...flagged,
      id,
      userId: flagged.userId!,
    });
  else await forget(db, ctx.workspaceId, id);
}

/**
 * Read each entry of the delivery as it is now, for a split both parts: the second part starts with the tags of the
 * first, and no event names it. A repeated or late delivery finds nothing to change.
 */
const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  // The add-on's attempt limit (addon.deadline) bounds every resend after Clockify's own 429.
  // raw-clock: the Clockify SDK compares this deadline with the real clock
  const deadline = Date.now() + policy.addon.deadline;
  for (const { id, entry } of await deliveredEntries(ctx.clockify, ctx))
    if (entry) await flag(ctx, id, entry, deadline);
    else await forget(database(ctx.db), ctx.workspaceId, id);
};
export default handler;
