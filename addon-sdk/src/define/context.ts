import type { decodeWebhookPayload } from "@apet97/clockify115-sdk/webhook-codecs";
import type { WebhookEventName } from "@apet97/clockify115-sdk/webhook-events";
import type { BodyLimitOptions } from "../adapters/body-limit";
import type { ClockifyPublicKeyInput } from "../clockify/clockify-crypto-key";
import type { ClockifyLifecycleMatchedClaims } from "../clockify/clockify-lifecycle";
import { createClockifySignatureParser } from "../clockify/clockify-public-key";
import { createClockifyJsonResponse } from "../clockify/clockify-security";
import type {
  ClockifyAddonClaims,
  ClockifySignatureParser,
} from "../clockify/clockify-signature-parser";
import { redactClockifyError } from "../clockify/clockify-observability";
import {
  BridgeGuardError,
  createClockifyBridgeClient,
  serviceOrigins,
  type BridgeWorkspace,
  type ServiceOriginOptions,
  type TokenSource,
} from "../clockify115";
import type { AddonErrorReporter } from "../shared/addon";
import type { AddonRequest } from "../shared/request";
import type { AddonResponse } from "../shared/response";
import type { AddonPlan, CompileOptions } from "./compile";
import type { Definition } from "./definition";
import type { HandlerContext, Result } from "./handlers";
import type { JobOptionsOverride, JobService } from "./jobs";
import type { OperationList, Uses } from "./policy";
import { settingValues, type Values } from "./settings";
import type { AddonStores, StorageOptions } from "./storage";

export interface RuntimeEnv
  extends StorageOptions, CompileOptions, BodyLimitOptions, ServiceOriginOptions {
  /** Exact Clockify iframe parent. Required to verify the signed service origins. */
  readonly parentOrigin?: string;
  readonly parser?: ClockifySignatureParser;
  readonly publicKey?: ClockifyPublicKeyInput;
  readonly expectedWorkspaceId?: string;
  readonly expectedAddonId?: string;
  readonly fetch?: typeof fetch;
  readonly decodeWebhookPayload?: typeof decodeWebhookPayload<WebhookEventName>;
  readonly jobOptions?: JobOptionsOverride;
  readonly webhookLeaseMs?: number;
  readonly onError?: AddonErrorReporter;
  readonly trustIncomingRequestId?: boolean;
  /** Resolve a verified application session to a transient signed component token. */
  readonly verifySession?: (
    request: AddonRequest,
  ) => string | undefined | Promise<string | undefined>;
}

export class InstallationRemoved extends Error {}

export type WaitUntil = (task: Promise<unknown>) => void;
export const continuation = Symbol("waitUntil");
type ContextRequest = AddonRequest & { readonly [continuation]?: WaitUntil };

export function errorReporter(onError?: AddonErrorReporter): AddonErrorReporter {
  return (error, { source, request }) => {
    onError?.(redactClockifyError(error), {
      source,
      ...(request && { request: { method: request.method, path: request.path, headers: {} } }),
    });
  };
}

export async function response(result: Result): Promise<AddonResponse> {
  const value = await result;
  if (value === undefined) return { status: 204 };
  if (value instanceof Response) {
    return {
      status: value.status,
      headers: Object.fromEntries(value.headers),
      body: value.body ? new Uint8Array(await value.arrayBuffer()) : undefined,
    };
  }
  if (typeof value === "string")
    return {
      status: 200,
      body: value,
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
      },
    };
  if (value === null || typeof value !== "object")
    return { ...createClockifyJsonResponse(null), body: JSON.stringify(value) };
  if (
    ("status" in value && typeof value.status === "number") ||
    "headers" in value ||
    "body" in value
  )
    return value as AddonResponse;
  return createClockifyJsonResponse(value);
}

function emptyWorkspace(workspaceId: string) {
  return new Proxy(Object.freeze({ workspaceId }), {
    get(target, key) {
      if (typeof key !== "string" || key === "workspaceId" || key === "then" || key === "toJSON")
        return Reflect.get(target, key);
      throw new BridgeGuardError("Declare this Clockify operation in the handler's uses.");
    },
  }) as BridgeWorkspace<Uses>;
}

export function services(
  definition: Definition,
  plan: AddonPlan,
  stores: AddonStores,
  jobs: JobService,
  env: RuntimeEnv & { readonly parentOrigin: string },
) {
  const { key } = definition;
  const { publicKey, parentOrigin, developer, developerWorkspaceId, localEmulatorOrigin } = env;
  const parser = env.parser ?? createClockifySignatureParser(key, { publicKey });
  const verification = {
    parser,
    expectedAddonId: env.expectedAddonId,
    expectedWorkspaceId: env.expectedWorkspaceId ?? (developer ? developerWorkspaceId : undefined),
  };
  const publicOrigin = plan.manifest.baseUrl;
  const origins = { parentOrigin, developer, developerWorkspaceId, localEmulatorOrigin };

  function verifyOrigins(claims: ClockifyAddonClaims) {
    const { workspaceId, addonId, backendUrl, reportsUrl, ptoUrl } = claims;
    if (
      claims.sub !== key ||
      !workspaceId?.trim() ||
      !addonId?.trim() ||
      !backendUrl ||
      !reportsUrl
    )
      return;
    try {
      return serviceOrigins({ ...origins, workspaceId, backendUrl, reportsUrl, ptoUrl });
    } catch {
      return;
    }
  }

  async function settings(workspaceId: string, addonId: string) {
    const persisted = plan.managed && (await stores.settings.load(workspaceId, addonId));
    const values = settingValues(plan.managed, persisted?.values ?? {});
    if (!values) throw new Error("Stored settings do not match the declaration.");
    return values;
  }

  async function context(
    request: ContextRequest,
    claims: ClockifyLifecycleMatchedClaims,
    handler: OperationList,
    { viewer, acceptedSettings }: { viewer?: string; acceptedSettings?: Values } = {},
  ): Promise<HandlerContext<Uses>> {
    const { workspaceId, addonId } = claims;
    async function client(
      spec: OperationList,
      componentToken?: string,
      writeFence?: () => Promise<void>,
    ) {
      if (!spec.uses?.length) return emptyWorkspace(workspaceId);
      const record = !componentToken && (await stores.installations.load(workspaceId, addonId));
      let tokenSource: TokenSource;
      if (componentToken) tokenSource = { kind: "viewer", componentToken };
      else if (record) tokenSource = { kind: "installation", record };
      else throw new InstallationRemoved("The installation is no longer available.");
      const bridge = await createClockifyBridgeClient({
        ...origins,
        parser,
        tokenSource,
        expectedWorkspaceId: workspaceId,
        expectedAddonId: addonId,
        scopeGuard: plan.policy.guard(spec),
        fetch: env.fetch,
        writeFence,
      });
      return bridge.workspace;
    }
    async function bind(spec: OperationList, writeFence?: () => Promise<void>, saved?: Values) {
      const [clockify, values] = await Promise.all([
        client(spec, writeFence ? undefined : viewer, writeFence),
        saved ?? settings(workspaceId, addonId),
      ]);
      return { clockify, settings: values };
    }
    return {
      workspaceId,
      addonId,
      claims,
      request,
      publicOrigin,
      parentOrigin,
      db: stores.db,
      ...(await bind(handler, undefined, acceptedSettings)),
      jobs: jobs.forInstallation({ workspaceId, addonId }, bind, request[continuation]),
    };
  }
  return {
    plan,
    definition,
    env,
    stores,
    context,
    verification,
    verifyOrigins,
    publicOrigin,
    onError: errorReporter(env.onError),
  };
}

export type Services = ReturnType<typeof services>;
