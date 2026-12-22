import type { ClockifyLag } from "@apet97/clockify115-sdk/lag";
import type { UnsafeUpdateError } from "@apet97/clockify115-sdk/updates";
import type { PossiblyCommittedCause } from "@apet97/clockify115-sdk/write-outcome";
import { BridgeGuardError } from "../clockify115/guard";
import { inputRefusalOf } from "../clockify115/input-refusal";
import { jobFenceErrorOf } from "../jobs/fence";
import { findCause } from "../shared/cause";
import { sleepOrAbort } from "../shared/retry";

const DEFAULT_ATTEMPTS = 3;
const FIRST_PAUSE_MS = 1_000;
const MAX_PAUSE_MS = 10_000;

export interface WriteOnceOptions<T> {
  /**
   * Look for the write's effect after an answer that does not settle it: a 429 with another body than Clockify's own
   * rate-limit message, a 5xx, another error reply, a
   * timeout or a lost answer. Return the record when Clockify has it (for an update: when the record shows the new
   * value), or `undefined`. It only decides whether the write is known to be applied; it never starts a resend.
   */
  readonly readBack?: () => Promise<T | undefined>;
  /** Sends in all for a request that provably never left the add-on. Defaults to 3. */
  readonly attempts?: number;
  /**
   * Runs before each resend of a write Clockify refused for its own rate limit. A write through a job's
   * `ctx.clockify` already checks the job's fence before every send; pass the check here for a write sent another way.
   * What it throws ends the helper; nothing was applied, because Clockify refused the earlier send.
   */
  readonly beforeResend?: () => void | Promise<void>;
  /** Ends the waits between sends and the read-back. Pass it to the write call too, to end the send. */
  readonly signal?: AbortSignal;
  /**
   * The waits before and between looks, from `createClockifyLag` in `@apet97/clockify115-sdk/lag`. By default the
   * read-back waits 5 s, and 30 s more before a second look when the first finds nothing. In a page or view, pass
   * `createClockifyLag({ scale: 0 })` to look once at once.
   */
  readonly lag?: ClockifyLag;
  /** The ID of the answer. Defaults to its `id` string; `false` for a write that answers without a record. */
  readonly extractId?: ((value: T) => string | null | undefined) | false;
}

export type WriteOnceResult<T> =
  /** Clockify answered with the record, or the read-back found it. */
  | { readonly status: "applied"; readonly value: T; readonly readBack: boolean }
  /**
   * Clockify is known to refuse this input, so it was not sent. `message` is Clockify's own text, such as "Tag name
   * cannot be longer than 100." Show it to the person. The same input is refused again.
   */
  | { readonly status: "refused"; readonly message: string; readonly error: unknown }
  /** The request never left the add-on, in any attempt. Sending it later is safe. */
  | { readonly status: "not-sent"; readonly attempts: number; readonly error: unknown }
  /**
   * Clockify refused every send for its own rate limit (a 429 whose `message` is "Too many requests!" or "Too many
   * requests"), which it answers before applying a write, so nothing was applied. Sending it later is safe.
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
 * a growing pause. Any other answer that does not settle the write, a 429 with another body included, runs
 * `readBack` after the model's settle wait, and the outcome is `applied` or `unresolved`.
 *
 * ```ts
 * const result = await writeOnce(
 *   () => ctx.clockify.timeEntries.update({ timeEntryId: entry.id, ...body, billable: true }),
 *   { readBack: async () => {
 *       const now = await ctx.clockify.timeEntries.get({ timeEntryId: entry.id });
 *       return now.billable ? now : undefined;
 *     } },
 * );
 * if (result.status !== "applied") unresolved.push(entry.id); // reconcile on the next run; never resend here
 * ```
 */
export async function writeOnce<T>(
  write: () => Promise<T>,
  options: WriteOnceOptions<T> = {},
): Promise<WriteOnceResult<T>> {
  const { readBack, signal, lag, extractId, beforeResend } = options;
  const attempts = options.attempts ?? DEFAULT_ATTEMPTS;
  if (!Number.isSafeInteger(attempts) || attempts < 1)
    throw new RangeError("attempts must be a whole number of at least 1.");
  // The optional peer loads here, not at import, so `/define` starts without it.
  const [{ createClockifyLag }, { resolveUncertainWrite, runWrite }, { UnsafeUpdateError }] =
    await Promise.all([
      import("@apet97/clockify115-sdk/lag"),
      import("@apet97/clockify115-sdk/write-outcome"),
      import("@apet97/clockify115-sdk/updates"),
    ]);
  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted();
    const outcome = await runWrite(write, {
      ...(extractId === undefined ? {} : { extractId }),
      ...(signal ? { signal } : {}),
      ...(beforeResend ? { beforeResend } : {}),
    });
    if (outcome.status === "created")
      return { status: "applied", value: outcome.value, readBack: false };
    rethrowOwn(outcome.error, UnsafeUpdateError);
    if (outcome.status === "refused" && outcome.reason.kind === "rate-limited") {
      const { sends, retryAfterMs } = outcome.reason;
      return {
        status: "rate-limited",
        sends,
        ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
        error: outcome.error,
      };
    }
    const message = inputRefusalOf(outcome.error);
    if (message !== undefined) return { status: "refused", message, error: outcome.error };
    if (outcome.status === "refused") {
      if (attempt >= attempts)
        return { status: "not-sent", attempts: attempt, error: outcome.error };
      await sleepOrAbort(
        Math.min(FIRST_PAUSE_MS * 2 ** (attempt - 1), MAX_PAUSE_MS),
        signal ? [signal] : [],
      );
      continue;
    }
    const { cause, statusCode, retryAfterMs, error } = outcome;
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
        lag: lag ?? createClockifyLag(signal ? { signal } : {}),
        ...(extractId === undefined ? {} : { extractId }),
      },
    );
    if (found.status === "found") return { status: "applied", value: found.value, readBack: true };
    if (found.status === "unreadable") rethrowOwn(found.error, UnsafeUpdateError);
    return unresolved(found.status);
  }
}
