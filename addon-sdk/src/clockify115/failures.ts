import type { AddonTokenRestrictionError } from "@apet97/clockify115-sdk/errors";
import { errors } from "../generated/behavior-policy";
import { jobFenceErrorOf } from "../jobs/fence";
import { findCause } from "../shared/cause";
import { BridgeGuardError, IncompleteResponseError, MalformedClockifyIdError } from "./guard";
import { once } from "../shared/once";

const loadErrors = /* @__PURE__ */ once(() => import("@apet97/clockify115-sdk/errors"));

export type ClockifyFailure =
  | { readonly kind: "expired" }
  /** `approved`: the time is in an approved week. `locked`: the date is before the lock date. Both are about the record, and not about the access of the person. */
  | {
      readonly kind: "forbidden";
      readonly reason?: "plan" | "permission" | "approved" | "locked";
    }
  | { readonly kind: "restricted"; readonly error: AddonTokenRestrictionError }
  | { readonly kind: "rate-limited"; readonly retryAfterMs?: number }
  | { readonly kind: "incomplete" }
  | { readonly kind: "unavailable" };

/** Tests `value` with the behaviour model's error matcher `id`; anything but a string matches nothing. */
function matchesError(
  matchers: readonly { readonly id: string; readonly pattern: string; readonly flags: string }[],
  id: string,
  value: unknown,
): boolean {
  const matcher = matchers.find((item) => item.id === id);
  return (
    matcher !== undefined &&
    typeof value === "string" &&
    new RegExp(matcher.pattern, matcher.flags).test(value)
  );
}

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function transportError(error: unknown) {
  return findCause(
    error,
    (value) => value instanceof BridgeGuardError || value instanceof IncompleteResponseError,
  );
}

async function providerFailure(
  error: unknown,
): Promise<ClockifyFailure | BridgeGuardError | undefined> {
  const {
    AddonTokenRestrictionError,
    classifyClockifyError,
    PartialOperationError,
    promoteApiError,
  } = await loadErrors();
  const transport = transportError(error);
  if (transport instanceof BridgeGuardError) return transport;
  const failure = fields(error);
  const classification = classifyClockifyError(error);
  const status =
    classification?.statusCode ??
    failure.statusCode ??
    failure.status ??
    fields(failure.rawResponse).status;
  if (
    transport instanceof IncompleteResponseError ||
    error instanceof PartialOperationError ||
    failure.kind === "incomplete" ||
    failure.kind === "partial" ||
    failure.partial === true ||
    failure.name === "IncompletePagesError" ||
    matchesError(errors.match, "addon.incomplete", failure.message) ||
    status === 206
  ) {
    return { kind: "incomplete" };
  }
  const code = classification?.code ?? failure.code;
  const { message, code: bodyCode, error: detail } = fields(failure.body);
  const messages = [
    failure.message,
    failure.body,
    message,
    bodyCode,
    detail,
    fields(detail).message,
  ].filter((value): value is string => typeof value === "string");
  if (
    code === "addon_token_restricted" ||
    failure.name === "AddonTokenRestrictionError" ||
    (status === 401 &&
      messages.some((value) => matchesError(errors.match, "addon.restricted", value)))
  ) {
    return {
      kind: "restricted",
      error: new AddonTokenRestrictionError({
        method: "?",
        path: "?",
        statusCode: 401,
        message: "Clockify does not allow this add-on operation.",
      }),
    };
  }
  // Clockify also refuses with 400 what the plan leaves out, such as a report over 31 days on the plan FREE. A feature that
  // a setting turned off has the same code in the SDK, but only the text about a plan names the plan.
  const plan = code === "feature_unavailable" && messages.some((value) => /\bplan\b/i.test(value));
  if (status === 400 && plan) return { kind: "forbidden", reason: "plan" };
  if (code === "entry_approved") return { kind: "forbidden", reason: "approved" };
  if (code === "entry_locked") return { kind: "forbidden", reason: "locked" };
  if (status === 401 || status === 403) {
    if (plan || messages.some((value) => matchesError(errors.match, "addon.plan", value.trim())))
      return { kind: "forbidden", reason: "plan" };
    if (messages.some((value) => matchesError(errors.match, "addon.permission", value)))
      return { kind: "forbidden", reason: "permission" };
    // The time-off list of a person whom the caller may not see (live-time-off-details.json of the SDK's recordings, row 97).
    // A token that Clockify does not take has the code 4017.
    if (status === 401 && bodyCode === 401 && message === "Unauthorized")
      return { kind: "forbidden", reason: "permission" };
    return status === 401 ? { kind: "expired" } : { kind: "forbidden" };
  }
  if (status === 402) return { kind: "forbidden" };
  if (status === 429) {
    const { retryAfterMs } = fields(promoteApiError(error));
    return typeof retryAfterMs === "number" && Number.isFinite(retryAfterMs) && retryAfterMs >= 0
      ? { kind: "rate-limited", retryAfterMs }
      : { kind: "rate-limited" };
  }
  if (classification || typeof status === "number") return { kind: "unavailable" };
  return undefined;
}

/** Sanitize provider failures. Guard refusals, job fence refusals and unrecognized application errors propagate to the caller. */
export async function classifyClockifyFailure(error: unknown): Promise<ClockifyFailure> {
  const fenced = jobFenceErrorOf(error);
  if (fenced) throw fenced;
  const failure = await providerFailure(error).catch(() => undefined);
  if (failure instanceof BridgeGuardError) throw failure;
  if (failure) return failure;
  if (error instanceof Error) throw error;
  return { kind: "unavailable" };
}

/**
 * Whether `error`, or an error in its cause chain, is Clockify saying the record does not exist:
 * HTTP 404, or HTTP 400 such as "Project doesn't belong to Workspace" for an unknown or malformed ID.
 * An ID the bridge refused to send because it cannot name a record counts too.
 */
export async function isClockifyNotFound(error: unknown): Promise<boolean> {
  if (findCause(error, (value) => value instanceof MalformedClockifyIdError)) return true;
  const sdk = await loadErrors().catch(() => undefined);
  if (!sdk) return false;
  return (
    findCause(
      error,
      (value): value is unknown => sdk.classifyClockifyError(value)?.code === "not_found",
    ) !== undefined
  );
}
