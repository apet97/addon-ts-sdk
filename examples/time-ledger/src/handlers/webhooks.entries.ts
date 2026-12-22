import { classifyClockifyError } from "@apet97/clockify115-sdk/errors";
import { createClockifyLag } from "@apet97/clockify115-sdk/lag";
import type { WebhookHandler } from "../generated/handlers.js";
import { database, finished, record, remove } from "../lib/ledger.js";

/** How often a delivery looks at an entry that keeps changing before it fails, so that Clockify sends it again. */
const MAX_READS = 5;

/**
 * Clockify can answer "not found" for an entry that was just created. So the first read of a delivery is made up to
 * five times in 1.5 seconds, a tenth of the SDK's usual waits: Clockify waits about 8 seconds for the answer.
 */
const lag = createClockifyLag({ scale: 0.1 });

type Context = Parameters<WebhookHandler<"webhooks.entries">>[0];

/**
 * The entry as Clockify has it now, or undefined when Clockify does not find it. After a deletion, or after a read
 * that found the entry, any refusal means that it is gone. Another failure fails the delivery, and Clockify sends it
 * again.
 */
async function current(ctx: Context, first: boolean) {
  const read = () =>
    ctx.clockify.timeEntries.get({ timeEntryId: ctx.payload.id });
  try {
    return await (first ? lag.readJustCreated(read) : read());
  } catch (error) {
    const failure = classifyClockifyError(error);
    if (first ? failure?.code === "not_found" : failure?.retryable === false)
      return;
    throw error;
  }
}

/**
 * Keep the entry as Clockify has it now. The payload only names it: a repeated, late or reordered delivery, a deletion
 * too, reads the current entry. Two deliveries of one entry can overlap, so the handler reads again after each write
 * and is done when the entry did not change. The hourly reconcile repairs a missed delivery.
 */
const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const db = database(ctx.db);
  const { id, userId } = ctx.payload;
  const fresh = ctx.event !== "TIME_ENTRY_DELETED";
  let kept: string | undefined;
  for (let reads = 0; reads < MAX_READS; reads++) {
    const read = await current(ctx, fresh && kept === undefined);
    // No proof of a deletion: the hourly reconcile adds the entry.
    if (!read && fresh && kept === undefined) return;
    const state = JSON.stringify(read ?? null);
    if (state === kept) return;
    const entry = read && finished({ ...read, id, userId });
    if (entry) await record(db, ctx.workspaceId, entry);
    else await remove(db, ctx.workspaceId, id);
    kept = state;
  }
  throw new Error("The entry changed after every read.");
};
export default handler;
