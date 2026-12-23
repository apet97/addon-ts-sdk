import type { ClockifyLag } from "@apet97/clockify115-sdk/lag";
import type { UnsafeUpdateError } from "@apet97/clockify115-sdk/updates";
import type { PossiblyCommittedCause } from "@apet97/clockify115-sdk/write-outcome";
import { BridgeGuardError } from "../clockify115/guard";
import { inputRefusalOf } from "../clockify115/input-refusal";
import { jobFenceErrorOf } from "../jobs/fence";
import { findCause } from "../shared/cause";
import { unnamedError } from "../shared/unnamed-record";
import { sleepOrAbort } from "../shared/retry";
import { once } from "../shared/once";
import { learnTime, type RequestTime } from "./request-time";

const loadLag = /* @__PURE__ */ once(() => import("@apet97/clockify115-sdk/lag"));
const loadWriteOutcome = /* @__PURE__ */ once(
  () => import("@apet97/clockify115-sdk/write-outcome"),
);
const loadUpdates = /* @__PURE__ */ once(() => import("@apet97/clockify115-sdk/updates"));
const loadErrors = /* @__PURE__ */ once(() => import("@apet97/clockify115-sdk/errors"));

const DEFAULT_ATTEMPTS = 3;
const FIRST_PAUSE_MS = 1_000;
const MAX_PAUSE_MS = 10_000;
const REQUEST_TIMEOUT = 408;
/** As `runWrite` of the Clockify SDK does it: `retry.refusedWrites` in its policy. */
const RESENDS_AFTER_REFUSAL = 10;

export interface WriteOnceOptions<T> {
  /**
   * Look for the write's effect after an answer that does not settle it: a 429 with another body than Clockify's own
   * rate-limit message, a 5xx, a timeout or a lost answer. Return the record when Clockify has it (for an update: when
   * the record shows the new value), or `undefined`. It only decides whether the write is known to be applied; it never
   * starts a resend. After a refusal it looks once, at once, because somebody else can have made the same change.
   */
  readonly readBack?: () => Promise<T | undefined>;
  /** Sends in all for a request that provably never left the add-on. Defaults to 3. */
  readonly attempts?: number;
  /**
   * Runs before each resend: of a write Clockify refused for its own rate limit, and of one that never left the
   * add-on. A write through a job's `ctx.clockify` already checks the job's fence before every send; pass the check here
   * for a write sent another way. What it throws ends the helper; nothing was applied by the earlier send. What it
   * returns is ignored, so a job's `ctx.fence` fits.
   */
  readonly beforeResend?: () => unknown;
  /** Ends the waits between sends and the read-back. Pass it to the write call too, to end the send. */
  readonly signal?: AbortSignal;
  /**
   * The waits before and between looks, from `createClockifyLag` in `@apet97/clockify115-sdk/lag`. By default the
   * read-back waits 5 s, and 30 s more before a second look when the first finds nothing. A request leaves out a wait
   * for which it has no time, and looks at once.
   */
  readonly lag?: ClockifyLag;
  /** The ID of the answer. Defaults to its `id` string; `false` for a write that answers without a record. */
  readonly extractId?: ((value: T) => string | null | undefined) | false;
}

/** The record that a write changes, read again directly before each send. */
export interface FreshRead<R> {
  /**
   * Read the record now, and return it, or `undefined` when it no longer needs the write. It runs before the first send
   * and before each resend, and `write` gets what it returned. A resend can come most of a minute after the first
   * send, and a person can change the record in that time: a body built before would overwrite the change. What it
   * throws ends the helper; nothing was applied. For the start of a timer it returns `undefined` while one runs.
   */
  readonly read: () => Promise<R | undefined>;
}

/** `read` returned `undefined`: the record no longer needs the write, and nothing was applied. */
export interface WriteNotNeeded {
  readonly status: "not-needed";
}

/** Ends the resend loop when `read` finds nothing left to do. It never leaves `writeOnce`. */
class NotNeeded extends Error {}

export type WriteOnceResult<T> =
  /** Clockify answered with the record, or the read-back found it. */
  | { readonly status: "applied"; readonly value: T; readonly readBack: boolean }
  /**
   * Clockify said no, so nothing was applied. `message` is its own text, such as "Tag name cannot be longer than 100."
   * Show it to the person. The same write is refused again until something changes in Clockify.
   */
  | {
      readonly status: "refused";
      readonly message: string;
      /** The HTTP status of the answer. Without it, Clockify is known to refuse this input, so it was not sent. */
      readonly statusCode?: number;
      readonly error: unknown;
    }
  /**
   * The request never left the add-on, in any attempt. Sending it later is safe, except for a write that does not name
   * its record: see `rate-limited`.
   */
  | { readonly status: "not-sent"; readonly attempts: number; readonly error: unknown }
  /**
   * Clockify refused every send for its own rate limit (a 429 whose `message` is "Too many requests!" or "Too many
   * requests"), which it answers before applying a write, so nothing was applied. Sending it later is safe. A start or
   * a stop of a timer and the delete of an invoice line do not name the record that they change: read the running timer
   * or the lines again first. The message of `error` says so.
   */
  | {
      readonly status: "rate-limited";
      readonly sends: number;
      /** The wait the last refusal asked for. The workspace request budget already holds later calls for it. */
      readonly retryAfterMs?: number;
      readonly error: unknown;
    }
  /**
   * Clockify may have applied the write, and the read-back did not find it, could not read, or was not given. Do not
   * send it again: reconcile later from what Clockify then shows, or tell the person to check.
   */
  | {
      readonly status: "unresolved";
      readonly cause: PossiblyCommittedCause;
      readonly statusCode?: number;
      /** For a 429 with another body: the wait the answer asked for. The workspace request budget already holds later calls for it. */
      readonly retryAfterMs?: number;
      readonly readBack: "absent" | "unreadable" | "skipped";
      readonly error: unknown;
    };

/** Clockify's own sentence in an error reply. A page of something in front of Clockify has none. */
function sentenceOf(error: unknown): string | undefined {
  const body = (error as { readonly body?: { readonly message?: unknown } | null }).body;
  const message = typeof body === "object" ? body?.message : undefined;
  return typeof message === "string" && message.trim() ? message : undefined;
}

/**
 * Errors that end the handler or job instead of becoming an outcome: a lost job lease, a call outside `uses`, and an
 * update body that could not be built from the record (`UnsafeUpdateError`, thrown before anything was sent).
 */
function rethrowOwn(error: unknown, unsafeUpdate: typeof UnsafeUpdateError): void {
  const fenced = jobFenceErrorOf(error);
  if (fenced) throw fenced;
  const own = findCause(
    error,
    (value): value is BridgeGuardError | UnsafeUpdateError =>
      value instanceof BridgeGuardError || value instanceof unsafeUpdate,
  );
  if (own) throw own;
}

/**
 * Send one Clockify write under rate limiting without ever resending a write that may have been applied (AM-4).
 *
 * The write goes through `ctx.clockify`, so it waits in the workspace request budget, and a 429 pauses every later
 * call of the workspace for the wait it asks for. Clockify's own rate-limit refusal (a 429 whose `message` is "Too many
 * requests!" or "Too many requests") is answered before the write is applied, so the peer SDK's `runWrite` sends the
 * write again after the refusal's `Retry-After` or a pause of 1 s doubling up to 10 s, plus jitter, at most 10 times, checking
 * `beforeResend` (and, through a job's `ctx.clockify`, the job's fence) before each resend; refused every time, the
 * outcome is `rate-limited`. A request that provably never left the add-on is sent again at most `attempts` times with
 * a growing pause. When Clockify says no (a 4xx with its message, but no timeout and no rate limit), the outcome is
 * `refused` at once. Any other answer that does not settle the write, a 429 with another body included, runs
 * `readBack` after the model's settle wait, and the outcome is `applied` or `unresolved`.
 *
 * A start or a stop of a timer and the delete of an invoice line do not name the record that they change. After a pause
 * that can be another timer or another line, so they are sent again only with `read`. Without it, one refusal ends the
 * helper with `rate-limited`.
 *
 * A job waits as long as Clockify asks. In a request somebody waits for the answer: a person 25 s for a page, view,
 * action or link, Clockify 7 s for a webhook or a lifecycle call. A wait that would end too late for that is not
 * started, and the outcome comes at once: `rate-limited`, `not-sent` or `unresolved`. For an outcome that the handler
 * of a request cannot use, throw its `error`: the kit then answers how much is saved and when to try again.
 *
 * ```ts
 * const get = () => ctx.clockify.timeEntries.get({ timeEntryId });
 * const result = await writeOnce(
 *   (entry) => ctx.clockify.timeEntries.update({ timeEntryId, body: timeEntryUpdate.body(entry, { billable: true }) }),
 *   {
 *     read: async () => { const entry = await get(); return entry.billable ? undefined : entry; },
 *     readBack: async () => { const entry = await get(); return entry.billable ? entry : undefined; },
 *   },
 * );
 * if (result.status !== "applied" && result.status !== "not-needed")
 *   unresolved.push(timeEntryId); // reconcile on the next run; never resend here
 * ```
 *
 * Pass `read` for each write that changes a record. `create-clockify-addon --check` refuses an update without it.
 */
export function writeOnce<T, R>(
  write: (current: R) => Promise<T>,
  options: WriteOnceOptions<T> & FreshRead<R>,
): Promise<WriteOnceResult<T> | WriteNotNeeded>;
export function writeOnce<T>(
  write: () => Promise<T>,
  options?: WriteOnceOptions<T>,
): Promise<WriteOnceResult<T>>;
export async function writeOnce<T, R>(
  write: (current: R) => Promise<T>,
  options: WriteOnceOptions<T> & Partial<FreshRead<R>> = {},
): Promise<WriteOnceResult<T> | WriteNotNeeded> {
  try {
    return await send(write, options);
  } catch (error) {
    if (error instanceof NotNeeded) return { status: "not-needed" };
    throw error;
  }
}

async function send<T, R>(
  write: (current: R) => Promise<T>,
  options: WriteOnceOptions<T> & Partial<FreshRead<R>>,
): Promise<WriteOnceResult<T>> {
  const { readBack, signal, lag, extractId, beforeResend, read } = options;
  const attempts = options.attempts ?? DEFAULT_ATTEMPTS;
  if (!Number.isSafeInteger(attempts) || attempts < 1)
    throw new RangeError("attempts must be a whole number of at least 1.");
  // The optional peer loads here, not at import, so `/define` starts without it.
  const [
    { createClockifyLag },
    { refusalPauseMs, resolveUncertainWrite, runWrite },
    { UnsafeUpdateError },
    { PartialOperationError },
  ] = await Promise.all([loadLag(), loadWriteOutcome(), loadUpdates(), loadErrors()]);
  /** The time of the request that sends the write. A job has none. */
  let time: RequestTime | undefined;
  const asking = <A>(call: () => A) =>
    learnTime((found) => {
      time = found;
    }, call);
  const left = () => time?.left() ?? Infinity;
  const signals = signal ? [signal] : [];
  let current: R | undefined;
  const refresh = async () => {
    if (!read) return;
    current = await asking(read);
    if (current === undefined) throw new NotNeeded();
  };
  /** The sends that Clockify's rate limit refused here, and those that never left the add-on. */
  let refused = 0;
  let unsent = 0;
  for (;;) {
    signal?.throwIfAborted();
    await refresh();
    const outcome = await runWrite(() => asking(() => write(current as R)), {
      ...(extractId === undefined ? {} : { extractId }),
      ...(signal ? { signal } : {}),
      // `runWrite` reads it before each pause, when the send has said whose time it is.
      get deadline() {
        return Date.now() + left();
      },
      async beforeResend() {
        await beforeResend?.();
        await refresh();
      },
    });
    if (outcome.status === "created")
      return { status: "applied", value: outcome.value, readBack: false };
    const { error } = outcome;
    rethrowOwn(error, UnsafeUpdateError);
    const limited = (sends: number, retryAfterMs?: number) =>
      ({
        status: "rate-limited",
        sends,
        ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
        error,
      }) as const;
    if (outcome.status === "refused" && outcome.reason.kind === "rate-limited")
      return limited(outcome.reason.sends, outcome.reason.retryAfterMs);
    const message = inputRefusalOf(error);
    if (message !== undefined) return { status: "refused", message, error };
    if (outcome.status === "refused") {
      // Set for a write that does not name its record. Only `read` can say whether it still fits after a pause.
      const marked = unnamedError(error);
      const once = marked !== undefined && !read;
      if (marked?.statusCode !== undefined) {
        const pause = refusalPauseMs(refused++, marked.retryAfterMs);
        if (once || refused > RESENDS_AFTER_REFUSAL || pause > left())
          return limited(refused, marked.retryAfterMs);
        await sleepOrAbort(pause, signals);
        await beforeResend?.();
        continue;
      }
      const pause = Math.min(FIRST_PAUSE_MS * 2 ** unsent++, MAX_PAUSE_MS);
      if (once || unsent >= attempts || pause > left())
        return { status: "not-sent", attempts: unsent, error };
      await sleepOrAbort(pause, signals);
      await beforeResend?.();
      continue;
    }
    const { cause, statusCode, retryAfterMs } = outcome;
    // A timeout says nothing, and of an operation with several calls some can be applied.
    const no =
      cause === "error-reply" &&
      statusCode !== REQUEST_TIMEOUT &&
      !(error instanceof PartialOperationError)
        ? sentenceOf(error)
        : undefined;
    if (no !== undefined) {
      const found = await readBack?.().catch((failure: unknown) => {
        rethrowOwn(failure, UnsafeUpdateError);
        return undefined;
      });
      if (found !== undefined) return { status: "applied", value: found, readBack: true };
      return { status: "refused", message: no, ...(statusCode && { statusCode }), error };
    }
    const unresolved = (look: "absent" | "unreadable" | "skipped") =>
      ({
        status: "unresolved",
        cause,
        ...(statusCode === undefined ? {} : { statusCode }),
        ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
        readBack: look,
        error,
      }) as const;
    if (!readBack) return unresolved("skipped");
    const found = await resolveUncertainWrite<T>(
      async () => {
        const value = await readBack();
        return value === undefined ? { status: "absent" } : { status: "found", value };
      },
      {
        lag:
          lag ??
          createClockifyLag({
            ...(signal ? { signal } : {}),
            sleep: async (ms) => {
              if (ms <= left()) await sleepOrAbort(ms, signals);
            },
          }),
        ...(extractId === undefined ? {} : { extractId }),
      },
    );
    if (found.status === "found") return { status: "applied", value: found.value, readBack: true };
    if (found.status === "unreadable") rethrowOwn(found.error, UnsafeUpdateError);
    return unresolved(found.status);
  }
}
