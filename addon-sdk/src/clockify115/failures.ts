import type { AddonTokenRestrictionError } from "@apet97/clockify115-sdk/errors";

export type ClockifyFailure =
  | { readonly kind: "expired" }
  | { readonly kind: "forbidden" }
  | { readonly kind: "restricted"; readonly error: AddonTokenRestrictionError }
  | { readonly kind: "rate-limited"; readonly retryAfterMs?: number }
  | { readonly kind: "incomplete" }
  | { readonly kind: "unavailable" };

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function restrictionMarker(error: Record<string, unknown>): boolean {
  const { message, code, error: detail } = fields(error.body);
  return [error.message, error.body, message, code, detail, fields(detail).message].some(
    (value) => typeof value === "string" && value.includes("API is not accessible"),
  );
}

/** Classify failures without retaining the original message, response, or credentials. */
export async function classifyClockifyFailure(error: unknown): Promise<ClockifyFailure> {
  const {
    AddonTokenRestrictionError,
    mapAddonTokenRestriction,
    PartialOperationError,
    promoteApiError,
  } = await import("@apet97/clockify115-sdk/errors");
  try {
    const failure = fields(error);
    const status = failure.statusCode ?? failure.status ?? fields(failure.rawResponse).status;
    if (
      error instanceof PartialOperationError ||
      failure.kind === "incomplete" ||
      failure.kind === "partial" ||
      failure.partial === true ||
      failure.name === "IncompletePagesError" ||
      failure.message === "incomplete record" ||
      status === 206
    ) {
      return { kind: "incomplete" };
    }
    if (
      error instanceof AddonTokenRestrictionError ||
      failure.name === "AddonTokenRestrictionError" ||
      failure.code === "addon_token_restricted" ||
      (status === 401 &&
        (mapAddonTokenRestriction(error, { authScheme: "addonToken" }) instanceof
          AddonTokenRestrictionError ||
          restrictionMarker(failure)))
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
    if (status === 401) return { kind: "expired" };
    if (status === 402 || status === 403) return { kind: "forbidden" };
    if (status === 429) {
      const { retryAfterMs } = fields(promoteApiError(error));
      return typeof retryAfterMs === "number" && Number.isFinite(retryAfterMs) && retryAfterMs >= 0
        ? { kind: "rate-limited", retryAfterMs }
        : { kind: "rate-limited" };
    }
  } catch {
    return { kind: "unavailable" };
  }
  return { kind: "unavailable" };
}
