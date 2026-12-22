import { isClockifyNotFound } from "../clockify115/failures";
import { COMPLETE_LIST } from "./reports";

type Interval = { readonly start?: string | null; readonly end?: string | null };
type EntryRecord = { readonly timeInterval?: Interval | null };
type EntryGetter<E> = {
  readonly timeEntries: { get(request: { readonly timeEntryId: string }): PromiseLike<E> };
};
type EntryLister = { readonly timeEntries: { listForUser(request: never): PromiseLike<unknown> } };

/** The parts of a time-entry delivery that say which entry to read: a webhook handler passes its whole `ctx`. */
export interface EntryDelivery<Event extends string = string> {
  readonly event: Event;
  readonly payload: { readonly id: string; readonly userId: string };
}

/** One entry that a delivery is about, as Clockify has it now. */
export interface DeliveredEntry<E> {
  readonly id: string;
  /** Undefined when Clockify has no entry with this ID: remove what the add-on keeps for it. */
  readonly entry: E | undefined;
}

/** A split part that began before the named one is looked for this far back. */
const SPLIT_LOOK_BACK_MS = 86_400_000;

const instant = (value: string | null | undefined) => Date.parse(value ?? "");

/**
 * The record that `read` returns, or undefined when Clockify has none with that ID: it was deleted before the handler
 * read it. Clockify says so with HTTP 400 "Time entry doesn't belong to Workspace", and only rarely with 404. Another
 * failure is thrown, so that Clockify sends a webhook delivery again.
 */
export async function currentRecord<T>(read: () => PromiseLike<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch (error) {
    if (await isClockifyNotFound(error)) return undefined;
    throw error;
  }
}

/**
 * The entries that a time-entry delivery is about, each as Clockify has it now: `for (const { id, entry } of await
 * deliveredEntries(ctx.clockify, ctx))`. Store `entry`, not the payload, and remove what you keep for `id` when `entry`
 * is undefined: the entry was deleted, by this event or since.
 *
 * `TIME_ENTRY_SPLIT` names one entry, and the split makes a second one that no event names. The answer holds the
 * second one too: each finished entry of the same person that ends where the named one starts, or starts where it
 * ends. So a webhook with that event also needs `timeEntries.listForUser` in `uses`.
 *
 * A bulk edit can send one event for each entry, or none, and a read just after a create can miss the new entry. A
 * scheduled job that reads the entries again repairs both.
 */
export async function deliveredEntries<E extends EntryRecord, const Event extends string>(
  clockify: EntryGetter<E> & ("TIME_ENTRY_SPLIT" extends Event ? EntryLister : unknown),
  delivery: EntryDelivery<Event>,
): Promise<DeliveredEntry<E>[]> {
  const { id, userId } = delivery.payload;
  // The type of `event` is a parameter here, so compare it as text.
  const event: string = delivery.event;
  if (event === "TIME_ENTRY_DELETED") return [{ id, entry: undefined }];
  const entry = await currentRecord(() => clockify.timeEntries.get({ timeEntryId: id }));
  const found: DeliveredEntry<E>[] = [{ id, entry }];
  const start = instant(entry?.timeInterval?.start);
  const end = instant(entry?.timeInterval?.end);
  // The call stays inside this branch: helper-operations.json then lists listForUser as an operation it may use.
  if (event === "TIME_ENTRY_SPLIT" && Number.isFinite(start) && Number.isFinite(end)) {
    // The optional peer loads here, not at import, so `/define` starts without it.
    const { entriesStartingIn } = await import("@apet97/clockify115-sdk/dates");
    const near = {
      start: new Date(start - SPLIT_LOOK_BACK_MS).toISOString(),
      end: new Date(end + 1).toISOString(),
    };
    for await (const row of entriesStartingIn(
      clockify.timeEntries as never,
      userId,
      near,
      COMPLETE_LIST,
    )) {
      const other = row as unknown as E & { readonly id: string };
      const touches =
        instant(other.timeInterval?.start) === end || instant(other.timeInterval?.end) === start;
      if (other.id !== id && touches) found.push({ id: other.id, entry: other });
    }
  }
  return found;
}
