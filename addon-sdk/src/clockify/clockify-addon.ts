import {
  Addon,
  reportAddonError,
  type AddonOptions,
  type AddonErrorReporter,
} from "../shared/addon";
import { RequestHandler } from "../shared/handler";
import { IllegalArgumentException } from "../shared/errors";
import { ClockifyManifest, ClockifySchemaVersion } from "./clockify-manifest";
import { ClockifyWebhook, ClockifyLifecycleEvent, ClockifyComponent } from "./clockify-models";
import {
  assertValidClockifyManifest,
  ClockifyManifestValidationError,
  validateClockifyMarketplaceRules,
} from "./clockify-manifest-validation";
import { createClockifySignatureParser } from "./clockify-public-key";
import type { ClockifySignatureParser, ClockifyWorkspaceRole } from "./clockify-signature-parser";
import { createClockifyJsonResponse } from "./clockify-security";
import {
  createClockifyInstallationWebhookTokenLookup,
  type ClockifyInstallationStore,
} from "./clockify-installation-store";
import {
  withClockifyVerifiedComponentRequest,
  withClockifyVerifiedWebhookRequest,
  withClockifyInstalledLifecycleRequest,
  withClockifyDeletedLifecycleRequest,
  withClockifyStatusChangedLifecycleRequest,
  withClockifySettingsUpdatedLifecycleRequest,
} from "./clockify-request-handlers";
import type {
  ClockifyInstalledLifecycleRequestHandler,
  ClockifyVerifiedComponentRequestHandler,
  ClockifyVerifiedWebhookRequestHandler,
  ClockifyTokenVerificationOptions,
  ClockifyWebhookVerificationOptions,
  ClockifyWebhookAuthTokenLookup,
} from "./clockify-request-types";
import type {
  ClockifyDeletedLifecyclePayload,
  ClockifyInstalledLifecyclePayload,
  ClockifyStatusChangedLifecyclePayload,
  ClockifySettingsUpdatedLifecyclePayload,
  ClockifyLifecycleMatchedClaims,
} from "./clockify-lifecycle";
import type { AddonRequest } from "../shared/request";

function descriptorsEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object")
    return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((value, index) => descriptorsEqual(value, right[index]));
  }

  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord).filter((key) => leftRecord[key] !== undefined);
  const rightKeys = Object.keys(rightRecord).filter((key) => rightRecord[key] !== undefined);
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(rightRecord, key) &&
        descriptorsEqual(leftRecord[key], rightRecord[key]),
    )
  );
}

export interface ClockifyVerifiedEndpointOptions extends ClockifyTokenVerificationOptions {
  readonly parser?: ClockifySignatureParser;
}

export interface ClockifyVerifiedComponentRequestOptions extends ClockifyVerifiedEndpointOptions {
  /** Only a viewer whose token names one of these roles opens the page. Another one gets 403. */
  readonly requiredRoles?: readonly ClockifyWorkspaceRole[];
}

export type ClockifyWebhookEndpointOptions = ClockifyVerifiedEndpointOptions &
  Omit<ClockifyWebhookVerificationOptions, "expectedEventType" | "expectedWebhookAuthToken"> &
  (
    | {
        expectedWebhookAuthToken: string;
        getExpectedWebhookAuthToken?: never;
        installationStore?: never;
      }
    | {
        getExpectedWebhookAuthToken: ClockifyWebhookAuthTokenLookup;
        expectedWebhookAuthToken?: never;
        installationStore?: never;
        onError?: AddonErrorReporter;
      }
    | {
        installationStore: Pick<ClockifyInstallationStore, "load">;
        expectedWebhookAuthToken?: never;
        getExpectedWebhookAuthToken?: never;
        baseUrl?: string;
        onError?: AddonErrorReporter;
      }
  );

function validWebhookStore(store?: Pick<ClockifyInstallationStore, "load">) {
  return typeof store?.load === "function";
}

type Descriptor = { readonly path: string };
type Field = "webhooks" | "lifecycle" | "components" | "settings";
type LifecyclePayload = {
  INSTALLED: ClockifyInstalledLifecyclePayload;
  DELETED: ClockifyDeletedLifecyclePayload;
  STATUS_CHANGED: ClockifyStatusChangedLifecyclePayload;
  SETTINGS_UPDATED: ClockifySettingsUpdatedLifecyclePayload;
};
type LifecycleHandler<K extends keyof LifecyclePayload> = (
  request: AddonRequest,
  payload: LifecyclePayload[K],
  claims: ClockifyLifecycleMatchedClaims,
  context: { claims: ClockifyLifecycleMatchedClaims; payload: LifecyclePayload[K] },
) => ReturnType<RequestHandler>;
const lifecycleWrappers: {
  [K in keyof LifecyclePayload]: (
    parser: ClockifySignatureParser,
    handler: LifecycleHandler<K>,
    options: ClockifyTokenVerificationOptions,
  ) => RequestHandler;
} = {
  INSTALLED: withClockifyInstalledLifecycleRequest,
  DELETED: withClockifyDeletedLifecycleRequest,
  STATUS_CHANGED: withClockifyStatusChangedLifecycleRequest,
  SETTINGS_UPDATED: withClockifySettingsUpdatedLifecycleRequest,
};

type HealthResult = boolean | { ok: boolean; details?: Record<string, unknown> };

export class ClockifyAddon<
  M extends { readonly schemaVersion: ClockifySchemaVersion } = ClockifyManifest<"1.4">,
> extends Addon<M> {
  private readonly descriptorBindings = new Map<
    string,
    { field: Field; index: number; descriptor: Descriptor | string }
  >();

  private registerManifestRoute(
    field: Field,
    kind: string,
    method: string,
    descriptor: Descriptor | string,
    handler: RequestHandler,
  ): void {
    const path = typeof descriptor === "string" ? descriptor : descriptor.path;
    const key = `${method}:${path}`;
    const owned = this.descriptorBindings.get(key);
    const manifest = this.manifest as M & Partial<Record<Field, unknown>>;
    const property = Object.getOwnPropertyDescriptor(manifest, field);
    const entries = manifest[field];
    const list = Array.isArray(entries) && field !== "settings" ? entries : undefined;
    const index =
      owned && list?.[owned.index]?.path === path
        ? owned.index
        : (list?.findIndex((item: Descriptor) => item.path === path) ?? -1);
    const existing = list ? list[index] : entries;
    if (
      (existing !== undefined && !descriptorsEqual(existing, descriptor)) ||
      (owned &&
        (existing === undefined ||
          owned.field !== field ||
          !descriptorsEqual(owned.descriptor, descriptor)))
    ) {
      throw new IllegalArgumentException(
        `Conflicting ${kind} is already declared for path ${path}.`,
      );
    }
    if (owned) return;
    const add = existing === undefined;
    if (add && (property ? !property.writable : !Object.isExtensible(manifest))) {
      throw new TypeError(`Cannot update manifest.${field}.`);
    }
    if (
      add &&
      list &&
      (!Object.isExtensible(list) || !Object.getOwnPropertyDescriptor(list, "length")?.writable)
    ) {
      throw new TypeError(`Cannot append to manifest.${field}.`);
    }
    const length = list?.length;
    const previous = list && add && list.push !== Array.prototype.push ? list.slice() : undefined;
    const binding = {
      field,
      index: index < 0 ? (length ?? 0) : index,
      descriptor: structuredClone(descriptor),
    };
    this.registerHandler(path, method, handler);
    try {
      if (add) {
        if (list) list.push(descriptor);
        else manifest[field] = field === "settings" ? descriptor : [descriptor];
      }
      this.descriptorBindings.set(key, binding);
    } catch (error) {
      this.unbindRoute(method, path);
      if (list && length !== undefined && list.length !== length) list.length = length;
      if (list && previous) Object.assign(list, previous);
      if (!list && add) {
        if (property) Object.defineProperty(manifest, field, property);
        else delete manifest[field];
      }
      throw error;
    }
  }

  registerWebhook(webhook: ClockifyWebhook<M["schemaVersion"]>, handler: RequestHandler): void {
    this.registerManifestRoute("webhooks", "webhook", Addon.HTTP_POST, webhook, handler);
  }

  registerLifecycleEvent(
    event: ClockifyLifecycleEvent<M["schemaVersion"]>,
    handler: RequestHandler,
  ): void {
    this.registerManifestRoute("lifecycle", "lifecycle event", Addon.HTTP_POST, event, handler);
  }

  registerComponent(
    component: ClockifyComponent<M["schemaVersion"]>,
    handler: RequestHandler,
  ): void {
    this.registerManifestRoute("components", "component", Addon.HTTP_GET, component, handler);
  }

  registerCustomSettings(path: string, handler: RequestHandler): void {
    this.registerManifestRoute("settings", "settings", Addon.HTTP_GET, path, handler);
  }

  private parser(options: ClockifyVerifiedEndpointOptions): ClockifySignatureParser {
    if (options.parser) return options.parser;
    const key = (this.manifest as { key?: unknown }).key;
    if (typeof key !== "string")
      throw new Error("Verified endpoints require a manifest key or a signature parser.");
    return createClockifySignatureParser(key);
  }

  registerVerifiedComponent(
    component: ClockifyComponent<M["schemaVersion"]>,
    options: ClockifyVerifiedComponentRequestOptions,
    handler: ClockifyVerifiedComponentRequestHandler,
  ): void {
    const roles = options.requiredRoles && new Set(options.requiredRoles);
    this.registerComponent(
      component,
      withClockifyVerifiedComponentRequest(
        this.parser(options),
        (request, claims, context) => {
          if (
            roles &&
            (typeof claims.workspaceRole !== "string" || !roles.has(claims.workspaceRole))
          ) {
            return createClockifyJsonResponse({ error: "Forbidden" }, { status: 403 });
          }
          return handler(request, claims, context);
        },
        options,
      ),
    );
  }

  registerVerifiedLifecycle<K extends keyof LifecyclePayload>(
    event: ClockifyLifecycleEvent<M["schemaVersion"]> & { readonly type: K },
    options: ClockifyVerifiedEndpointOptions,
    handler: LifecycleHandler<K>,
  ): void {
    const type: K = event.type;
    this.registerLifecycleEvent(
      event,
      lifecycleWrappers[type](this.parser(options), handler, options),
    );
  }

  registerVerifiedInstalledLifecycle(
    path: string,
    options: ClockifyVerifiedEndpointOptions,
    handler: ClockifyInstalledLifecycleRequestHandler,
  ): void {
    this.registerLifecycleEvent(
      { path, type: "INSTALLED" } as ClockifyLifecycleEvent<M["schemaVersion"]>,
      withClockifyInstalledLifecycleRequest(this.parser(options), handler, options),
    );
  }

  registerVerifiedWebhook(
    webhook: ClockifyWebhook<M["schemaVersion"]>,
    options: ClockifyWebhookEndpointOptions,
    handler: ClockifyVerifiedWebhookRequestHandler,
  ): void {
    const policy = { ...options, expectedEventType: webhook.event };
    const hasTokenSource =
      policy.expectedWebhookAuthToken !== undefined ||
      policy.getExpectedWebhookAuthToken !== undefined;
    if (policy.installationStore !== undefined) {
      if (hasTokenSource || !validWebhookStore(policy.installationStore)) {
        throw new Error("Verified webhooks require exactly one valid token source.");
      }
      const lookup = createClockifyInstallationWebhookTokenLookup(
        policy.installationStore,
        webhook.path,
        { baseUrl: policy.baseUrl },
      );
      this.registerWebhook(
        webhook,
        withClockifyVerifiedWebhookRequest(
          this.parser(policy),
          { ...policy, getExpectedWebhookAuthToken: lookup },
          handler,
        ),
      );
      return;
    }
    this.registerWebhook(
      webhook,
      withClockifyVerifiedWebhookRequest(this.parser(policy), policy, handler),
    );
  }

  registerHealthEndpoint(
    path = "/healthz",
    check: () => HealthResult | Promise<HealthResult> = () => true,
  ): void {
    this.registerHandler(path, Addon.HTTP_GET, async (request) => {
      let result: HealthResult;
      try {
        result = await check();
      } catch (error) {
        reportAddonError(this.options.onError, error, { source: "health", request });
        result = false;
      }
      const ok = typeof result === "boolean" ? result : result.ok;
      const details = typeof result === "object" ? result.details : undefined;
      return createClockifyJsonResponse(
        { status: ok ? "ok" : "unavailable", ...(details && { details }) },
        { status: ok ? 200 : 503 },
      );
    });
  }
}

export function finalizeClockifyAddon<M extends ClockifyManifest<ClockifySchemaVersion>>(
  addon: ClockifyAddon<M>,
): M {
  const manifest = addon.getManifest();
  assertValidClockifyManifest(manifest);
  const marketplace = validateClockifyMarketplaceRules(manifest);
  if (!marketplace.ok) throw new ClockifyManifestValidationError(marketplace.issues);
  return manifest;
}

export function createValidatedClockifyAddon<
  M extends { readonly schemaVersion: ClockifySchemaVersion },
>(manifest: M, manifestPath?: string, options?: AddonOptions): ClockifyAddon<M> {
  assertValidClockifyManifest(manifest);
  return new ClockifyAddon(manifest, manifestPath, options);
}
