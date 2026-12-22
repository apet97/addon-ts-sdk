import { writeOnce, type WriteOnceResult } from "./writes";

type Interval = { readonly start?: string | null; readonly end?: string | null };
type Entry = {
  readonly id?: string | null;
  readonly userId?: string | null;
  readonly timeInterval?: Interval | null;
};

/** The timer to stop, as the handler read it when it decided. */
type Timer = {
  readonly id: string;
  readonly userId: string;
  readonly timeInterval: { readonly start: string };
};

export type StopTimerResult<E> =
  | { readonly status: "stopped"; readonly entry: E }
  /** The timer had ended, was deleted, or got another start before the write. Nothing was sent, or nothing ran. */
  | { readonly status: "not-running" }
  /**
   * The person started another timer between the read and the write, and Clockify stopped that one: `entry`. Tell the
   * person. A stopped timer cannot run on, but they can start a new one.
   */
  | { readonly status: "other-stopped"; readonly entry: E }
  | Exclude<WriteOnceResult<E>, { readonly status: "applied" }>;

const RECENT_ENTRIES = 50;

const sameTimer = (entry: Entry, timer: Timer) =>
  entry.id === timer.id &&
  Date.parse(entry.timeInterval?.start ?? "") === Date.parse(timer.timeInterval.start);

/**
 * Stop one running timer, the one that the handler decided on. Clockify's stop (`timeEntries.updateForUser`) names a
 * person and no entry: it ends whichever timer of that person runs at that moment. So this reads the running timer
 * directly before each send, sends nothing when it is another one, and compares the ID and the start in the answer.
 * It needs `timeEntries.listForUser` and `timeEntries.updateForUser` in `uses`. `end` is an instant, such as
 * `ctx.now()`; Clockify stores whole seconds.
 *
 * One case has no name: the person starts another timer right before the send, and the answer is lost too. Clockify can
 * then have stopped that other timer, and the result, `stopped` or `not-running`, tells only about the first one.
 */
export async function stopTimer<E extends Entry>(
  clockify: {
    readonly timeEntries: {
      listForUser(request: never): PromiseLike<readonly E[]>;
      updateForUser(request: never): PromiseLike<unknown>;
    };
  },
  timer: Timer,
  options: { readonly end: number | string | Date; readonly signal?: AbortSignal },
): Promise<StopTimerResult<E>> {
  const { userId } = timer;
  const at = Math.floor(new Date(options.end).getTime() / 1000) * 1000;
  const end = new Date(at).toISOString();
  const list = (request: object) =>
    clockify.timeEntries.listForUser({ userId, ...request } as never);
  const result = await writeOnce<E, E>(
    async () => (await clockify.timeEntries.updateForUser({ userId, end } as never)) as E,
    {
      ...(options.signal && { signal: options.signal }),
      read: async () =>
        (await list({ "in-progress": true })).find(
          (entry) => !entry.timeInterval?.end && sameTimer(entry, timer),
        ),
      // After an unclear answer: the entry with an end, whoever set it. The end tells below whose it is.
      readBack: async () =>
        (await list({ "page-size": RECENT_ENTRIES })).find(
          (entry) => entry.timeInterval?.end && sameTimer(entry, timer),
        ),
    },
  );
  switch (result.status) {
    case "not-needed":
      return { status: "not-running" };
    case "applied": {
      const entry = result.value;
      if (!sameTimer(entry, timer)) return { status: "other-stopped", entry };
      return Date.parse(entry.timeInterval?.end ?? "") === at
        ? { status: "stopped", entry }
        : { status: "not-running" };
    }
    case "refused":
      // Recorded: 404 when the person has no running timer.
      return result.statusCode === 404 ? { status: "not-running" } : result;
    case "unresolved":
    case "not-sent":
    case "rate-limited":
      return result;
  }
}
