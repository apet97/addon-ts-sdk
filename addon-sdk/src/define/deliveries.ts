import { isClockifyNotFound } from "../clockify115/failures";

type EntryGetter<E> = {
  readonly timeEntries: { get(request: { readonly timeEntryId: string }): PromiseLike<E> };
};

/** What a delivery says about its record: a webhook handler passes its whole `ctx`. */
export interface RecordDelivery {
  readonly event: string;
  readonly receivedAt: number;
  now(): number;
}

/** A time-entry delivery also names the entry. */
export interface EntryDelivery extends RecordDelivery {
  readonly payload: { readonly id: string };
}

/**
 * Clockify waits about 8 s for the answer to a delivery. A quarter of the SDK's waits, 3.75 s in all, leaves time for
 * the reads.
 */
const LAG_SCALE = 0.25;
/** Clockify shows a new record long before this time. What it does not show then, somebody deleted. */
const SHOWN_WITHIN_MS = 15_000;

/** Whether an event reports a record that is new. Clockify sends it again when `currentRecord` does not find the record. */
export const reportsNewRecord = (event: string): boolean => /^NEW_|_CREATED$/.test(event);

/**
 * The record of a delivery as `read` returns it now, or undefined when Clockify no longer has it:
 * `currentRecord(ctx, () => ctx.clockify.projects.get({ projectId: id }))`.
 *
 * Clockify says "not found" with HTTP 400 "Time entry doesn't belong to Workspace", or with 404. It can say the same for
 * a short time about a record that it has just created. So the read is repeated after a pause. A record that is still
 * not there is gone, except for an event that reports a new record: that failure is thrown, so that Clockify sends the
 * delivery again. When the record is not there 15 seconds after the delivery arrived first, somebody deleted it, and a
 * later attempt gets undefined. One read is enough then, and for a deletion: a person can undo it before its delivery
 * arrives. Each other failure is thrown, because it does not say that the record is gone.
 */
export async function currentRecord<T>(
  delivery: RecordDelivery,
  read: () => PromiseLike<T>,
): Promise<T | undefined> {
  const { event, receivedAt } = delivery;
  const created = reportsNewRecord(event);
  const settled = event.endsWith("_DELETED") || delivery.now() - receivedAt >= SHOWN_WITHIN_MS;
  // The optional peer loads here, not at import, so `/define` starts without it.
  const [{ createClockifyLag }, { classifyClockifyError }] = await Promise.all([
    import("@apet97/clockify115-sdk/lag"),
    import("@apet97/clockify115-sdk/errors"),
  ]);
  const lag = createClockifyLag({ scale: LAG_SCALE });
  try {
    if (settled) return await read();
    return await (created
      ? lag.readJustCreated(async () => read())
      : lag.retryNotFound(async () => read()));
  } catch (error) {
    if ((settled || !created) && (await isClockifyNotFound(error))) return undefined;
    // The emulator refuses the read of a deleted entry with its own 501, where Clockify answers "not found".
    if (settled && classifyClockifyError(error)?.serverCode === "emulator_unknown")
      return undefined;
    throw error;
  }
}

/**
 * The time entry of a delivery as Clockify has it now: `const entry = await deliveredEntry(ctx.clockify, ctx)`. Store
 * it, not the payload, and remove what you keep for `ctx.payload.id` when it is undefined. See `currentRecord` for an
 * entry that Clockify does not show yet.
 *
 * Each event names one entry, and one is enough. A split sends `TIME_ENTRY_UPDATED` for the first part and
 * `NEW_TIME_ENTRY` for the second. `NEW_TIME_ENTRY` can also name an entry that still runs, or one that the add-on
 * already knows, after an undo. A bulk edit can send one event for each entry, or none: a scheduled job that reads the
 * entries again repairs that.
 */
export function deliveredEntry<E>(
  clockify: EntryGetter<E>,
  delivery: EntryDelivery,
): Promise<E | undefined> {
  return currentRecord(delivery, () =>
    clockify.timeEntries.get({ timeEntryId: delivery.payload.id }),
  );
}
