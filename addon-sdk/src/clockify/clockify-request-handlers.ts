import type { AddonResponse } from "../shared/response";
import type { RequestHandler } from "../shared/handler";
import type { ClockifySignatureParser } from "./clockify-signature-parser";
import type { ClockifyLifecycleMatchedClaims } from "./clockify-lifecycle";
import {
  clockifyLifecyclePayloadMatchesClaims,
  isClockifyDeletedLifecyclePayload,
  isClockifyInstalledLifecyclePayload,
  isClockifySettingsUpdatedLifecyclePayload,
  isClockifyStatusChangedLifecyclePayload,
} from "./clockify-lifecycle";
import {
  ClockifyDeletedLifecycleRequestHandler,
  ClockifyHandler,
  ClockifyHandlerOptions,
  ClockifyInstalledLifecycleRequestHandler,
  ClockifyRequestVerificationOptions,
  ClockifySettingsUpdatedLifecycleRequestHandler,
  ClockifyStatusChangedLifecycleRequestHandler,
  ClockifyTokenVerificationOptions,
  ClockifyVerifiedComponentRequestHandler,
  ClockifyVerifiedLifecycleRequestHandler,
  ClockifyVerifiedRequestHandler,
  ClockifyVerifiedWebhookRequestHandler,
  ClockifyVerifiedWebhookRequestOptions,
} from "./clockify-request-types";
import {
  verifyClockifyComponentRequest,
  verifyClockifyLifecycleRequest,
  verifyClockifyRequest,
  verifyClockifyWebhookRequest,
} from "./clockify-request-verifiers";

function unauthorizedResponse(): AddonResponse {
  return { status: 401, body: "Unauthorized" };
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function withClockifyMatchedLifecycleRequest<Payload>(
  parser: ClockifySignatureParser,
  isPayload: (value: unknown) => value is Payload,
  handler: (
    request: Parameters<RequestHandler>[0],
    payload: Payload,
    claims: ClockifyLifecycleMatchedClaims,
    context: {
      claims: ClockifyLifecycleMatchedClaims;
      payload: Payload;
    },
  ) => ReturnType<RequestHandler>,
  options: ClockifyTokenVerificationOptions = {},
): RequestHandler {
  const policy = { ...options };
  return async (request) => {
    const result = await verifyClockifyLifecycleRequest(parser, request, policy);
    if (!result.ok) {
      return unauthorizedResponse();
    }

    const payload = request.body;
    if (!isPayload(payload) || !clockifyLifecyclePayloadMatchesClaims(payload, result.claims)) {
      return unauthorizedResponse();
    }

    return handler(request, payload, result.claims, {
      claims: result.claims,
      payload,
    });
  };
}

export function withClockifyVerifiedRequest(
  parser: ClockifySignatureParser,
  options: ClockifyRequestVerificationOptions,
  handler: ClockifyVerifiedRequestHandler,
): RequestHandler {
  const policy = { ...options };
  return async (request) => {
    const result = await verifyClockifyRequest(parser, request, policy);
    if (!result.ok) {
      return unauthorizedResponse();
    }

    return handler(request, result.claims, {
      claims: result.claims,
      eventType: result.eventType,
    });
  };
}

export function withClockifyVerifiedComponentRequest(
  parser: ClockifySignatureParser,
  handler: ClockifyVerifiedComponentRequestHandler,
  options: ClockifyTokenVerificationOptions = {},
): RequestHandler {
  const policy = { ...options };
  return async (request) => {
    const result = await verifyClockifyComponentRequest(parser, request, policy);
    if (!result.ok) {
      return unauthorizedResponse();
    }

    return handler(request, result.claims, { claims: result.claims });
  };
}

export function withClockifyVerifiedLifecycleRequest(
  parser: ClockifySignatureParser,
  handler: ClockifyVerifiedLifecycleRequestHandler,
  options: ClockifyTokenVerificationOptions = {},
): RequestHandler {
  const policy = { ...options };
  return async (request) => {
    const result = await verifyClockifyLifecycleRequest(parser, request, policy);
    if (!result.ok) {
      return unauthorizedResponse();
    }

    return handler(request, result.claims, { claims: result.claims });
  };
}

export function withClockifyInstalledLifecycleRequest(
  parser: ClockifySignatureParser,
  handler: ClockifyInstalledLifecycleRequestHandler,
  options: ClockifyTokenVerificationOptions = {},
): RequestHandler {
  return withClockifyMatchedLifecycleRequest(
    parser,
    isClockifyInstalledLifecyclePayload,
    handler,
    options,
  );
}

export function withClockifyStatusChangedLifecycleRequest(
  parser: ClockifySignatureParser,
  handler: ClockifyStatusChangedLifecycleRequestHandler,
  options: ClockifyTokenVerificationOptions = {},
): RequestHandler {
  return withClockifyMatchedLifecycleRequest(
    parser,
    isClockifyStatusChangedLifecyclePayload,
    handler,
    options,
  );
}

export function withClockifySettingsUpdatedLifecycleRequest(
  parser: ClockifySignatureParser,
  handler: ClockifySettingsUpdatedLifecycleRequestHandler,
  options: ClockifyTokenVerificationOptions = {},
): RequestHandler {
  return withClockifyMatchedLifecycleRequest(
    parser,
    isClockifySettingsUpdatedLifecyclePayload,
    handler,
    options,
  );
}

export function withClockifyDeletedLifecycleRequest(
  parser: ClockifySignatureParser,
  handler: ClockifyDeletedLifecycleRequestHandler,
  options: ClockifyTokenVerificationOptions = {},
): RequestHandler {
  return withClockifyMatchedLifecycleRequest(
    parser,
    isClockifyDeletedLifecyclePayload,
    handler,
    options,
  );
}

export function withClockifyVerifiedWebhookRequest(
  parser: ClockifySignatureParser,
  options: ClockifyVerifiedWebhookRequestOptions,
  handler: ClockifyVerifiedWebhookRequestHandler,
): RequestHandler {
  const policy = { ...options };
  if (!isNonEmptyString(policy.expectedEventType)) {
    throw new Error("withClockifyVerifiedWebhookRequest requires a nonblank expectedEventType.");
  }
  const hasFixedToken = policy.expectedWebhookAuthToken !== undefined;
  const hasTokenLookup = policy.getExpectedWebhookAuthToken !== undefined;
  if (hasFixedToken === hasTokenLookup) {
    throw new Error(
      "withClockifyVerifiedWebhookRequest requires exactly one of expectedWebhookAuthToken or getExpectedWebhookAuthToken.",
    );
  }
  if (hasTokenLookup && typeof policy.getExpectedWebhookAuthToken !== "function") {
    throw new Error("getExpectedWebhookAuthToken must be a function.");
  }

  if (hasFixedToken && !isNonEmptyString(policy.expectedWebhookAuthToken)) {
    throw new Error("expectedWebhookAuthToken must be a nonblank string.");
  }
  return async (request) => {
    const result = await verifyClockifyWebhookRequest(parser, request, policy);
    if (!result.ok) return unauthorizedResponse();
    return handler(request, result.claims, { claims: result.claims, eventType: result.eventType });
  };
}

export function withClockifyHandler<Kind extends ClockifyHandlerOptions["kind"]>(
  parser: ClockifySignatureParser,
  options: Extract<ClockifyHandlerOptions, { kind: Kind }>,
  handler: ClockifyHandler<Kind>,
): RequestHandler;

export function withClockifyHandler(
  parser: ClockifySignatureParser,
  options: ClockifyHandlerOptions,
  handler: ClockifyHandler,
): RequestHandler {
  switch (options.kind) {
    case "verified": {
      const { kind: _kind, ...rest } = options;
      return withClockifyVerifiedRequest(parser, rest, (request, _claims, context) =>
        handler(request, context),
      );
    }
    case "component": {
      const { kind: _kind, ...rest } = options;
      return withClockifyVerifiedComponentRequest(
        parser,
        (request, _claims, context) => handler(request, context),
        rest,
      );
    }
    case "lifecycle": {
      const { kind: _kind, ...rest } = options;
      return withClockifyVerifiedLifecycleRequest(
        parser,
        (request, _claims, context) => handler(request, context),
        rest,
      );
    }
    case "installed": {
      const { kind: _kind, ...rest } = options;
      return withClockifyInstalledLifecycleRequest(
        parser,
        (request, _payload, _claims, context) => handler(request, context),
        rest,
      );
    }
    case "statusChanged": {
      const { kind: _kind, ...rest } = options;
      return withClockifyStatusChangedLifecycleRequest(
        parser,
        (request, _payload, _claims, context) => handler(request, context),
        rest,
      );
    }
    case "settingsUpdated": {
      const { kind: _kind, ...rest } = options;
      return withClockifySettingsUpdatedLifecycleRequest(
        parser,
        (request, _payload, _claims, context) => handler(request, context),
        rest,
      );
    }
    case "deleted": {
      const { kind: _kind, ...rest } = options;
      return withClockifyDeletedLifecycleRequest(
        parser,
        (request, _payload, _claims, context) => handler(request, context),
        rest,
      );
    }
    case "webhook": {
      const { kind: _kind, ...rest } = options;
      return withClockifyVerifiedWebhookRequest(parser, rest, (request, _claims, context) =>
        handler(request, context),
      );
    }
  }
}
