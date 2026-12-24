import { reportAddonError } from "../shared/addon";
import type { AddonRequest } from "../shared/request";
import { constantTimeEqual } from "../shared/constant-time";
import { AddonStorageError } from "../shared/errors";
import { ClockifyAddonClaims, ClockifySignatureParser } from "./clockify-signature-parser";
import {
  ClockifyRequestVerificationOptions,
  ClockifyRequestVerificationResult,
  ClockifyTokenVerificationOptions,
  ClockifyTokenVerificationResult,
  ClockifyVerifiedWebhookRequestOptions,
  ClockifyWebhookVerificationResult,
} from "./clockify-request-types";
import {
  ClockifyHeaders,
  ClockifyQueryParams,
  getClockifyHeaderValues,
} from "./clockify-request-wire";

function checkClockifyClaimContext(
  claims: ClockifyAddonClaims,
  options: ClockifyTokenVerificationOptions,
): "workspace-id-mismatch" | "addon-id-mismatch" | undefined {
  if (
    options.expectedWorkspaceId !== undefined &&
    claims.workspaceId !== options.expectedWorkspaceId
  ) {
    return "workspace-id-mismatch";
  }
  if (options.expectedAddonId !== undefined && claims.addonId !== options.expectedAddonId) {
    return "addon-id-mismatch";
  }
  return undefined;
}

/**
 * Whether this is the token of a page. Clockify puts it into the address of the page, so each person who opens the page
 * can read it, and signs it with the key of every other token. Only this kind of token has a role.
 */
function isPageToken(claims: ClockifyAddonClaims): boolean {
  return claims.workspaceRole !== undefined;
}

function getSingleClockifyHeader<
  Reason extends "ambiguous-signature" | "ambiguous-event-type" | "ambiguous-token",
>(
  headers: AddonRequest["headers"],
  name: string,
  ambiguousReason: Reason,
): { ok: true; value?: string } | { ok: false; reason: Reason } {
  const values = getClockifyHeaderValues(headers, name);
  if (values.length > 1) {
    return { ok: false, reason: ambiguousReason };
  }
  return { ok: true, value: values[0] };
}

function getSingleClockifyQueryParam(
  query: AddonRequest["query"],
  name: string,
): { ok: true; value?: string } | { ok: false; reason: "ambiguous-token" } {
  const values = query?.getAll(name) ?? [];
  if (values.length > 1) {
    return { ok: false, reason: "ambiguous-token" };
  }
  return { ok: true, value: values[0] };
}

export async function verifyClockifyRequest(
  parser: ClockifySignatureParser,
  request: AddonRequest,
  options: ClockifyRequestVerificationOptions = {},
): Promise<ClockifyRequestVerificationResult> {
  return verifyEnvelope(parser, readEnvelope(request, options), options);
}

function readEnvelope(request: AddonRequest, options: ClockifyRequestVerificationOptions) {
  const { headers } = request;
  return {
    signature: getSingleClockifyHeader(
      headers,
      options.signatureHeader ?? ClockifyHeaders.SIGNATURE,
      "ambiguous-signature",
    ),
    event: getSingleClockifyHeader(
      headers,
      options.eventHeader ?? ClockifyHeaders.WEBHOOK_EVENT_TYPE,
      "ambiguous-event-type",
    ),
  } as const;
}

async function verifyEnvelope(
  parser: ClockifySignatureParser,
  { signature, event }: ReturnType<typeof readEnvelope>,
  options: ClockifyRequestVerificationOptions,
): Promise<ClockifyRequestVerificationResult> {
  if (!signature.ok) {
    return signature;
  }

  const token = signature.value;

  if (!token) {
    return { ok: false, reason: "missing-signature" };
  }

  let claims: ClockifyAddonClaims;
  try {
    claims = await parser.parseClaims(token);
  } catch {
    return { ok: false, reason: "invalid-signature" };
  }

  if (options.requireExpiration && !Number.isFinite(claims.exp)) {
    return { ok: false, reason: "missing-expiration" };
  }
  const contextMismatch = checkClockifyClaimContext(claims, options);
  if (contextMismatch) {
    return { ok: false, reason: contextMismatch };
  }
  if (!event.ok) {
    return event;
  }

  const eventType = event.value;

  if (options.expectedEventType !== undefined) {
    if (!eventType) {
      return { ok: false, reason: "missing-event-type" };
    }
    if (eventType !== options.expectedEventType) {
      return { ok: false, reason: "event-type-mismatch" };
    }
  }

  return eventType === undefined ? { ok: true, claims } : { ok: true, claims, eventType };
}

function hasExpectedEvent(options?: ClockifyVerifiedWebhookRequestOptions) {
  return typeof options?.expectedEventType === "string" && options.expectedEventType.trim() !== "";
}

export async function verifyClockifyWebhookRequest(
  parser: ClockifySignatureParser,
  request: AddonRequest,
  options: ClockifyVerifiedWebhookRequestOptions,
): Promise<ClockifyWebhookVerificationResult> {
  if (!hasExpectedEvent(options)) {
    return { ok: false, reason: "missing-expected-event-type" };
  }
  const fixed = options.expectedWebhookAuthToken;
  const lookup = options.getExpectedWebhookAuthToken;
  if (
    lookup === undefined
      ? typeof fixed !== "string" || !fixed.trim()
      : typeof lookup !== "function" || fixed !== undefined
  ) {
    return { ok: false, reason: "missing-expected-webhook-auth-token" };
  }
  const envelope = readEnvelope(request, options);
  const result = await verifyEnvelope(parser, envelope, {
    expectedEventType: options.expectedEventType,
    requireExpiration: options.requireExpiration,
  });

  if (!result.ok) return result;
  if (
    typeof result.claims.workspaceId !== "string" ||
    result.claims.workspaceId.trim() === "" ||
    typeof result.claims.addonId !== "string" ||
    result.claims.addonId.trim() === ""
  ) {
    return { ok: false, reason: "missing-installation-context" };
  }
  const contextMismatch = checkClockifyClaimContext(result.claims, options);
  if (contextMismatch) {
    return { ok: false, reason: contextMismatch };
  }

  const eventType = result.eventType!;
  const { workspaceId, addonId } = result.claims;
  const expected = lookup ? await lookup({ workspaceId, addonId, eventType }) : fixed;
  if (typeof expected !== "string" || !expected.trim()) {
    if (options.getExpectedWebhookAuthToken) {
      reportAddonError(
        options.onError,
        new AddonStorageError("getExpectedWebhookAuthToken returned no stored token."),
        { source: "router", request, workspaceId },
      );
    }
    return { ok: false, reason: "missing-expected-webhook-auth-token" };
  }
  if (
    !envelope.signature.ok ||
    !envelope.signature.value ||
    !constantTimeEqual(envelope.signature.value, expected)
  ) {
    // A person who opened a page has a signed token too. Only one that Clockify sent is a problem of the owner.
    if (!isPageToken(result.claims)) {
      reportAddonError(
        options.onError,
        new AddonStorageError(
          "A signed webhook was refused: its token is not the stored one. The next INSTALLED of the workspace stores the current tokens.",
        ),
        { source: "router", request, workspaceId },
      );
    }
    return { ok: false, reason: "webhook-token-mismatch" };
  }

  return { ok: true, claims: result.claims, eventType };
}

export async function verifyClockifyToken(
  parser: ClockifySignatureParser,
  token: string | undefined | null,
  options: ClockifyTokenVerificationOptions = {},
): Promise<ClockifyTokenVerificationResult> {
  if (!token || token.trim() === "") {
    return { ok: false, reason: "missing-token" };
  }

  let claims: ClockifyAddonClaims;
  try {
    claims = await parser.parseClaims(token);
  } catch {
    return { ok: false, reason: "invalid-token" };
  }

  const contextMismatch = checkClockifyClaimContext(claims, options);
  if (contextMismatch) {
    return { ok: false, reason: contextMismatch };
  }
  if (options.requireExpiration && !Number.isFinite(claims.exp)) {
    return { ok: false, reason: "missing-expiration" };
  }

  return { ok: true, claims };
}

export async function verifyClockifyComponentRequest(
  parser: ClockifySignatureParser,
  request: AddonRequest,
  options: ClockifyTokenVerificationOptions = {},
): Promise<ClockifyTokenVerificationResult> {
  const token = getSingleClockifyQueryParam(request.query, ClockifyQueryParams.AUTH_TOKEN);
  if (!token.ok) {
    return token;
  }

  return verifyClockifyToken(parser, token.value, {
    ...options,
    requireExpiration: options.requireExpiration ?? true,
  });
}

export async function verifyClockifyLifecycleRequest(
  parser: ClockifySignatureParser,
  request: AddonRequest,
  options: ClockifyTokenVerificationOptions = {},
): Promise<ClockifyTokenVerificationResult> {
  const token = getSingleClockifyHeader(
    request.headers,
    ClockifyHeaders.LIFECYCLE_TOKEN,
    "ambiguous-token",
  );
  if (!token.ok) {
    return token;
  }

  const result = await verifyClockifyToken(parser, token.value, {
    ...options,

    requireExpiration: options.requireExpiration ?? false,
  });
  // A person who opens a page must not be able to install, change or remove the add-on.
  return result.ok && isPageToken(result.claims) ? { ok: false, reason: "invalid-token" } : result;
}

/** @deprecated Alias of {@link verifyClockifyComponentRequest}. */
export const verifyComponentToken = verifyClockifyComponentRequest;

/** @deprecated Alias of {@link verifyClockifyLifecycleRequest}. */
export const verifyLifecycleToken = verifyClockifyLifecycleRequest;

/** @deprecated Alias of {@link verifyClockifyWebhookRequest}. */
export const verifyWebhookToken = verifyClockifyWebhookRequest;
