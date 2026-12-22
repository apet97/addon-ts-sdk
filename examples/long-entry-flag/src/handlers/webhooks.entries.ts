import { policy } from "@apet97/clockify115-sdk/behavior";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import { resendRefusedWrite } from "@apet97/clockify115-sdk/write-outcome";
import { deliveredEntry, writeOnce } from "@apet97/clockify-addon-sdk/define";
import type { WebhookHandler } from "../generated/handlers.js";
import {
  TAG,
  database,
  forget,
  isLong,
  remember,
  rename,
} from "../lib/flags.js";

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

/** The entry as it is now, its tags, and whether it is long. */
async function look(ctx: Context) {
  const entry = await deliveredEntry(ctx.clockify, ctx);
  if (!entry) return;
  const long = isLong(entry, ctx.settings.thresholdHours);
  return { entry, long, tags: entry.tagIds ?? [] };
}

/**
 * Read the entry as it is now. A finished entry longer than the threshold carries the long-entry tag and is listed;
 * any other entry does not carry it and is not listed. So a repeated or late delivery, a deletion too, finds nothing
 * to change. Each part of a split entry has events of its own.
 */
const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  // The add-on's attempt limit (addon.deadline) bounds every resend after Clockify's own 429.
  // raw-clock: the Clockify SDK compares this deadline with the real clock
  const deadline = Date.now() + policy.addon.deadline;
  const db = database(ctx.db);
  const { id: timeEntryId, userId, user } = ctx.payload;
  let tag: string | undefined;
  const last: { seen?: Awaited<ReturnType<typeof look>> } = {};
  // A person can edit the entry while the save waits after a 429, so each send looks at the entry again first.
  const saved = await writeOnce(
    ({ entry, tagIds }) =>
      ctx.clockify.timeEntries.update({
        timeEntryId,
        body: timeEntryUpdate.body(entry, { tagIds }),
      }),
    {
      deadline,
      read: async () => {
        last.seen = await look(ctx);
        if (!last.seen?.long && !last.seen?.tags.length) return;
        if (!tag) {
          tag = await tagId(ctx, deadline);
          // The save sends every field of the entry, so the entry is read last: an edit during the tag calls stays.
          last.seen = await look(ctx);
          if (!last.seen) return;
        }
        const { entry, long, tags } = last.seen;
        if (long === tags.includes(tag)) return;
        // The row goes before the save, so an entry that Clockify refuses to save is not listed with its old length.
        await forget(db, ctx.workspaceId, timeEntryId);
        return {
          entry,
          tagIds: long ? [...tags, tag] : tags.filter((id) => id !== tag),
        };
      },
    },
  );
  // Clockify sends the delivery again after an error, and the handler then reads what the entry holds.
  if (saved.status !== "applied" && saved.status !== "not-needed")
    throw saved.error;
  const { seen } = last;
  const entry = saved.status === "applied" ? saved.value : seen?.entry;
  if (entry && seen?.long)
    await remember(db, ctx.workspaceId, {
      ...entry,
      id: timeEntryId,
      userId: entry.userId!,
    });
  else await forget(db, ctx.workspaceId, timeEntryId);
  if (user?.name) await rename(db, ctx.workspaceId, userId, user.name);
};
export default handler;
