import { classifyClockifyError } from "@apet97/clockify115-sdk/errors";
import { createClockifyLag } from "@apet97/clockify115-sdk/lag";
import { policy } from "@apet97/clockify115-sdk/behavior";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import { resendRefusedWrite } from "@apet97/clockify115-sdk/write-outcome";
import type { SqlDatabase } from "@apet97/clockify-addon-sdk/stores/sql";
import type { WebhookHandler } from "../generated/handlers.js";
import { TAG, database, forget, isLong, remember } from "../lib/flags.js";

type Context = Parameters<WebhookHandler<"webhooks.entries">>[0];

/** How often a delivery looks at an entry that keeps changing before it fails, so that Clockify sends it again. */
const MAX_READS = 5;

/**
 * Clockify can answer "not found" for an entry that was just created. So a read that finds no entry is made up to five
 * times in 1.5 seconds, a tenth of the SDK's usual waits: Clockify waits about 8 seconds for the answer. A deletion
 * expects "not found" and reads once.
 */
const lag = createClockifyLag({ scale: 0.1 });

/**
 * The entry as Clockify has it now, or undefined when Clockify does not find it. Another refusal, such as a token
 * without the permission, says nothing about the entry: it fails the delivery, and Clockify sends it again.
 */
async function current(ctx: Context) {
  const deleted = ctx.event === "TIME_ENTRY_DELETED";
  const read = () =>
    ctx.clockify.timeEntries.get({ timeEntryId: ctx.payload.id });
  try {
    return await (deleted ? read() : lag.readJustCreated(read));
  } catch (error) {
    const failure = classifyClockifyError(error);
    if (failure?.code === "not_found") return;
    // The emulator refuses the read of a deleted entry with its own 501, where Clockify answers "not found".
    if (deleted && failure?.serverCode === "emulator_unknown") return;
    throw error;
  }
}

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

type Entry = NonNullable<Awaited<ReturnType<typeof current>>>;

/**
 * Give a finished entry longer than the threshold the tag, and take it off any other entry. Returns the entry as saved.
 * The row goes before the save, so an entry that Clockify refuses to save is not listed with its old length.
 */
async function tag(
  ctx: Context,
  db: SqlDatabase,
  entry: Entry,
  long: boolean,
  deadline: number,
): Promise<Entry> {
  const tags = entry.tagIds ?? [];
  const known = long || tags.length ? await tagId(ctx, deadline) : undefined;
  const tagged = known !== undefined && tags.includes(known);
  if (long === tagged) return entry;
  await forget(db, ctx.workspaceId, ctx.payload.id);
  const tagIds = long ? [...tags, known!] : tags.filter((id) => id !== known);
  const update = {
    timeEntryId: entry.id!,
    body: timeEntryUpdate.body(entry, { tagIds }),
  };
  return resendRefusedWrite(() => ctx.clockify.timeEntries.update(update), {
    deadline,
  });
}

/** What the add-on decides by and keeps, to see whether the entry changed. */
const stateOf = ({ userId, timeInterval, tagIds }: Entry) =>
  JSON.stringify([
    userId,
    timeInterval.start,
    timeInterval.end,
    [...(tagIds ?? [])].sort(),
  ]);

/**
 * Read the entry as it is now. A finished entry longer than the threshold carries the long-entry tag and is listed;
 * any other entry does not carry it and is not listed. So a repeated or late delivery, a deletion too, finds nothing
 * to change. Two deliveries of one entry can overlap, so the handler reads again after each decision and is done when
 * the entry did not change.
 */
const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  // The add-on's attempt limit (addon.deadline) bounds every resend after Clockify's own 429.
  // raw-clock: the Clockify SDK compares this deadline with the real clock
  const deadline = Date.now() + policy.addon.deadline;
  const db = database(ctx.db);
  const fresh = ctx.event !== "TIME_ENTRY_DELETED";
  let kept: string | undefined;
  for (let reads = 0; reads < MAX_READS; reads++) {
    const read = await current(ctx);
    // No proof of a deletion: the entry waits for its next event.
    if (!read && fresh && kept === undefined) return;
    if (kept === (read ? stateOf(read) : "gone")) return;
    if (!read) {
      await forget(db, ctx.workspaceId, ctx.payload.id);
      kept = "gone";
      continue;
    }
    const long = isLong(read, ctx.settings.thresholdHours);
    if (!long) await forget(db, ctx.workspaceId, ctx.payload.id);
    const entry = await tag(ctx, db, read, long, deadline);
    if (long)
      await remember(db, ctx.workspaceId, {
        ...entry,
        id: entry.id!,
        userId: entry.userId!,
      });
    kept = stateOf(entry);
  }
  throw new Error("The entry changed after every read.");
};
export default handler;
