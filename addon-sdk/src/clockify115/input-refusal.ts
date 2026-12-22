import { JobFenceError } from "../jobs/fence";
import { findCause } from "../shared/cause";
import { cloneOf } from "../shared/clone";
import { once } from "../shared/once";
import { markUnnamed, readFirst, type UnnamedRecord } from "../shared/unnamed-record";

const loadErrors = /* @__PURE__ */ once(() => import("@apet97/clockify115-sdk/errors"));
const loadInputLimits = /* @__PURE__ */ once(() => import("@apet97/clockify115-sdk/input-limits"));

const INPUT_REFUSAL = Symbol.for("@apet97/clockify-addon-sdk/inputRefusal");
/** The Clockify SDK's mark on a write that was not applied, which its `runWrite` and `classifyWriteOutcome` read. */
const NOT_SENT = Symbol.for("@apet97/clockify115-sdk.notSent");

export async function sentBody(request: Request): Promise<unknown> {
  const type = request.headers.get("content-type") ?? "";
  try {
    return type.startsWith("multipart/form-data")
      ? Object.fromEntries(await cloneOf(request).formData())
      : await cloneOf(request).json();
  } catch {
    // Without a readable body no limit applies, so Clockify decides.
    return undefined;
  }
}

/**
 * Refuse a request that Clockify is known to refuse, before it is sent. The error is the one that Clockify's own
 * answer gives, a `BadRequestError` with Clockify's message, marked as not sent. After a send, an
 * error reply does not prove that a write was not applied, so a job would have to report the row as unknown.
 */
export async function refuseKnownInput(operation: string, request: Request): Promise<void> {
  const { INPUT_LIMIT_OPERATIONS, inputLimitRefusal } = await loadInputLimits();
  if (!INPUT_LIMIT_OPERATIONS.includes(operation)) return;
  const refusal = inputLimitRefusal(operation, await sentBody(request));
  if (!refusal) return;
  const { code, message } = refusal;
  const { BadRequestError } = await loadErrors();
  throw Object.defineProperties(new BadRequestError({ code, message }), {
    [INPUT_REFUSAL]: { value: message },
    [NOT_SENT]: { value: true },
  });
}

/**
 * The error of a write that the job's fence stopped before the request left. The Clockify client wraps an error of its
 * transport, but passes its own class for a lost connection on as it is. So the mark reaches `runWrite`, and the row of
 * a job can be sent again.
 */
export async function stoppedWrite({ reason }: JobFenceError): Promise<Error> {
  const { ClockifyConnectionError } = await loadErrors();
  const cause = new JobFenceError(reason, true);
  return Object.defineProperty(new ClockifyConnectionError({ message: reason, cause }), NOT_SENT, {
    value: true,
  });
}

/**
 * Clockify's rate-limit refusal of a write that does not name the record that it changes. No helper of the Clockify SDK
 * sends the write again, because the message is not Clockify's own and the mark says that nothing was applied.
 */
export async function refusedOnce(record: UnnamedRecord, response: Response): Promise<Error> {
  const { RateLimitError } = await loadErrors();
  const { headers, redirected, status, statusText, type, url } = response;
  void response.body?.cancel().catch(() => undefined);
  const error = new RateLimitError({
    statusCode: status,
    message: `Clockify refused this write for its rate limit. ${readFirst(record)}`,
    body: { code: status, message: "Too many requests. Nothing was changed." },
    rawResponse: { headers, redirected, status, statusText, type, url },
  });
  return markUnnamed(Object.defineProperty(error, NOT_SENT, { value: true }), record);
}

/** Clockify's message about an input that the client refused to send, or undefined for another error. */
export function inputRefusalOf(error: unknown): string | undefined {
  const refused = findCause(
    error,
    (value): value is { readonly [INPUT_REFUSAL]: string } =>
      typeof value === "object" && value !== null && INPUT_REFUSAL in value,
  );
  return refused?.[INPUT_REFUSAL];
}
