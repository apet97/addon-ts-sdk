import { isClockifyNotFound } from "../clockify115/failures";

type EntryGetter<E> = {
  readonly timeEntries: { get(request: { readonly timeEntryId: string }): PromiseLike<E> };
};

/** The parts of a time-entry delivery that say which entry to read: a webhook handler passes its whole `ctx`. */
export interface EntryDelivery {
  readonly event: string;
  readonly payload: { readonly id: string };
}

/**
 * Clockify waits about 8 s for the answer to a delivery. A quarter of the SDK's waits, 3.75 s in all, leaves time for
 * the reads.
 */
const LAG_SCALE = 0.25;

/**
 * The record of a delivery as `read` returns it now, or undefined when Clockify no longer has it:
 * `currentRecord(ctx, () => ctx.clockify.projects.get({ projectId: id }))`.
 *
 * Clockify says "not found" with HTTP 400 "Time entry doesn't belong to Workspace", or with 404. It can say the same for
 * a short time about a record that it has just created. So the read is repeated after a pause. A record that is still
 * not there is gone, except for an event that reports a new record: that failure is thrown, so that Clockify sends the
 * delivery again. A deletion is read once, without a pause: a person can undo it before its delivery arrives. Each other
 * failure is thrown too, because it does not say that the record is gone.
 */
export async function currentRecord<T>(
  delivery: { readonly event: string },
  read: () => PromiseLike<T>,
): Promise<T | undefined> {
  const { event } = delivery;
  const created = /^NEW_|_CREATED$/.test(event);
  const deleted = event.endsWith("_DELETED");
  // The optional peer loads here, not at import, so `/define` starts without it.
  const [{ createClockifyLag }, { classifyClockifyError }] = await Promise.all([
    import("@apet97/clockify115-sdk/lag"),
    import("@apet97/clockify115-sdk/errors"),
  ]);
  const lag = createClockifyLag({ scale: LAG_SCALE });
  try {
    if (deleted) return await read();
    return await (created
      ? lag.readJustCreated(async () => read())
      : lag.retryNotFound(async () => read()));
  } catch (error) {
    if (!created && (await isClockifyNotFound(error))) return undefined;
    // The emulator refuses the read of a deleted entry with its own 501, where Clockify answers "not found".
    if (deleted && classifyClockifyError(error)?.serverCode === "emulator_unknown")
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
