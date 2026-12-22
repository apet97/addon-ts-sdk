import type { AddonScopeName, AddonScopeOperationName } from "@apet97/clockify115-sdk/addon-scopes";
import type { ClockifyClient } from "@apet97/clockify115-sdk/create-client" with {
  "resolution-mode": "import",
};
import type { ClockifyInstallationContext } from "../clockify/clockify-installation-store";
import { verifyClockifyToken } from "../clockify/clockify-request-verifiers";
import { addon } from "../generated/behavior-policy";
import { ClockifySignatureParser } from "../clockify/clockify-signature-parser";
import { jobFenceErrorOf } from "../jobs/fence";
import { once } from "../shared/once";
import { classifyClockifyFailure, type ClockifyFailure } from "./failures";
import {
  BridgeGuardError,
  compileManifestScopeGuard,
  createBridgeGuard,
  type BridgeGuardOptions,
  type ManifestScopeGuard,
  type ManifestScopeOptions,
  type OperationsForScopes,
} from "./guard";
import { serviceOrigins, type ServiceOriginOptions, type ServiceOrigins } from "./origins";

export { classifyClockifyFailure, isClockifyNotFound, type ClockifyFailure } from "./failures";
export {
  BridgeGuardError,
  compileManifestScopeGuard,
  createBridgeGuard,
  type BridgeGuardOptions,
  type ManifestScopeGuard,
  type ManifestScopeOptions,
  type OperationsForScopes,
} from "./guard";
export {
  serviceOrigins,
  type ServiceOriginInput,
  type ServiceOriginOptions,
  type ServiceOrigins,
} from "./origins";

const loadClient = /* @__PURE__ */ once(() => import("@apet97/clockify115-sdk/create-client"));

export type TokenSource =
  | { readonly kind: "installation"; readonly record: ClockifyInstallationContext }
  | { readonly kind: "viewer"; readonly componentToken: string };

type Workspace = ReturnType<ClockifyClient["workspace"]>;

/**
 * The options of a call, without those that say how often it is sent again: the add-on's client decides that itself, and
 * they would change nothing.
 */
type BridgeOptions<Options> = Options extends object
  ? Omit<Options, "maxRetries" | "retryMutationMethods">
  : Options;

/** A call of the SDK's client. Its second parameter holds the options. */
type BridgeCall<Call> = Call extends (...args: infer Args) => infer Result
  ? (
      ...args: {
        [Index in keyof Args]: Index extends "1" ? BridgeOptions<Args[Index]> : Args[Index];
      }
    ) => Result
  : Call;

export type BridgeWorkspace<Name extends AddonScopeOperationName = AddonScopeOperationName> = Pick<
  Workspace,
  "workspaceId"
> & {
  readonly [
    Resource in keyof Workspace & string as Extract<Name, `${Resource}.${string}`> extends never
      ? never
      : Resource
  ]: {
    readonly [
      Method in keyof Workspace[Resource] & string as `${Resource}.${Method}` extends Name
        ? Method
        : never
    ]: BridgeCall<Workspace[Resource][Method]>;
  };
};

export type ClockifyBridgeOptions<Name extends AddonScopeOperationName = AddonScopeOperationName> =
  ServiceOriginOptions &
    Pick<BridgeGuardOptions, "fetch" | "writeFence" | "writes" | "repeatFence"> & {
      readonly parser: ClockifySignatureParser;
      readonly tokenSource: TokenSource;
      readonly parentOrigin: string;
      readonly expectedWorkspaceId?: string;
      readonly expectedAddonId?: string;
    } & (
      | (ManifestScopeOptions<Name> & {
          readonly scopeGuard?: never;
        })
      | {
          readonly scopeGuard: ManifestScopeGuard<Name>;
          readonly scopes?: never;
          readonly allowedOperations?: never;
        }
    );

export interface ClockifyBridgeClient<
  Name extends AddonScopeOperationName = AddonScopeOperationName,
> {
  readonly client: ClockifyClient;
  readonly workspace: BridgeWorkspace<Name>;
  readonly origins: ServiceOrigins;
  readonly workspaceId: string;
  readonly addonId: string;
  readonly userId: string;
  readonly allowedOperations: readonly Name[];
  /** Return the callback value or a sanitized provider failure. Guard refusals and application errors propagate. */
  run<T>(
    fn: (workspace: BridgeWorkspace<Name>) => T | PromiseLike<T>,
  ): Promise<T | ClockifyFailure>;
}

function hasSourceTag(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    (value.kind === "installation" || value.kind === "viewer")
  );
}

async function verifySource({
  tokenSource: source,
  parser,
  expectedWorkspaceId,
  expectedAddonId,
}: ClockifyBridgeOptions) {
  if (!(parser instanceof ClockifySignatureParser) || !hasSourceTag(source)) {
    throw new TypeError("Supply a Clockify signature parser and a tagged token source.");
  }
  const record = source.kind === "installation" ? source.record : undefined;
  const token = source.kind === "viewer" ? source.componentToken : record?.authToken;
  const installation = record && {
    workspaceId: record.workspaceId,
    addonId: record.addonId,
    userId: record.addonUserId,
  };
  if (typeof token !== "string") throw new TypeError("Missing Clockify credential.");
  const result = await verifyClockifyToken(parser, token, {
    expectedWorkspaceId,
    expectedAddonId,
    requireExpiration: source.kind === "viewer",
  });
  if (!result.ok) throw new Error("Clockify credential verification failed.");
  const { workspaceId, addonId, user, backendUrl, reportsUrl, ptoUrl } = result.claims;
  const userId = user ?? installation?.userId;
  if (!workspaceId?.trim() || !addonId?.trim() || !userId?.trim() || !backendUrl || !reportsUrl) {
    throw new Error("Missing signed Clockify identity or service address.");
  }
  if (
    installation &&
    (workspaceId !== installation.workspaceId ||
      addonId !== installation.addonId ||
      userId !== installation.userId)
  )
    throw new Error("Clockify installation identity mismatch.");
  return { token, workspaceId, addonId, userId, backendUrl, reportsUrl, ptoUrl };
}

function boundWorkspace<Name extends AddonScopeOperationName>(
  workspace: Workspace,
  policy: ManifestScopeGuard,
): BridgeWorkspace<Name> {
  const resources = new Map<string, object>();
  const { workspaceId } = workspace;
  return new Proxy(Object.freeze({ workspaceId }), {
    get(target, key) {
      if (typeof key !== "string" || key === "workspaceId") return Reflect.get(target, key);
      if (resources.has(key)) return resources.get(key);
      const resource = Reflect.get(workspace, key);
      if (!resource || typeof resource !== "object" || key.startsWith("_")) return undefined;
      const methods = new Proxy(
        {},
        {
          get(_, method) {
            if (typeof method !== "string" || method === "then" || method === "toJSON")
              return undefined;
            if (!policy.allows(key + "." + method))
              throw new BridgeGuardError("The handler cannot use this Clockify operation.");
            return (
              request?: { workspaceId?: string; "sort-column"?: string },
              options?: object,
            ) => {
              // The client is bound to the verified workspace. Naming that same workspace is harmless
              // (the Clockify SDK's own scoped client accepts it too); naming another one is refused.
              if (request?.workspaceId !== undefined) {
                if (request.workspaceId !== workspaceId)
                  throw new BridgeGuardError(
                    "The Clockify client is bound to the verified workspace; leave out workspaceId.",
                  );
                const { workspaceId: _bound, ...rest } = request;
                request = rest;
              }
              // Without a sort, Clockify gives equal assignments in another order on each page, so a walk can repeat one and
              // leave out another. By ID each one comes once. The Clockify SDK holds the recording:
              // spec/evidence/recordings/live-assignments-order.json, rows 39 to 42 and 66 to 73.
              if (key + "." + method === "scheduling.list")
                request = { ...request, "sort-column": request?.["sort-column"] ?? "ID" };
              // The client's maxRetries of 0 applies; a job's guard may raise this call's one budget.
              return resource[method](request, { ...options, maxRetries: undefined });
            };
          },
        },
      );
      resources.set(key, methods);
      return methods;
    },
  }) as BridgeWorkspace<Name>;
}

/**
 * Once a fence refuses a request, the client refuses every later fence call and dispatch with the same error. An outer
 * retry that restarts a request cannot send it past a refused fence. A job's transport checks its fence itself.
 */
function latchFences({
  fetch: dispatch = globalThis.fetch,
  writeFence,
  repeatFence,
}: Pick<BridgeGuardOptions, "fetch" | "writeFence" | "repeatFence">) {
  let refusal: { readonly error: unknown } | undefined;
  const latch = (check: (() => Promise<void> | void) | undefined) =>
    check &&
    (async () => {
      if (refusal) throw refusal.error;
      try {
        await check();
      } catch (error) {
        refusal ??= { error };
        throw error;
      }
    });
  return {
    writeFence: latch(writeFence),
    repeatFence: latch(repeatFence),
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      if (refusal) throw refusal.error;
      try {
        return await dispatch(input, init);
      } catch (error) {
        if (jobFenceErrorOf(error)) refusal ??= { error };
        throw error;
      }
    },
  };
}

/** Build a workspace client from a verified credential and a manifest or precompiled policy. */
export function createClockifyBridgeClient<const Scope extends AddonScopeName>(
  options: ClockifyBridgeOptions & {
    readonly scopes: readonly Scope[];
    readonly allowedOperations?: never;
  },
): Promise<ClockifyBridgeClient<OperationsForScopes<Scope>>>;
export async function createClockifyBridgeClient<const Name extends AddonScopeOperationName>(
  options: ClockifyBridgeOptions<Name>,
): Promise<ClockifyBridgeClient<Name>>;
export async function createClockifyBridgeClient<Name extends AddonScopeOperationName>(
  options: ClockifyBridgeOptions<Name>,
): Promise<ClockifyBridgeClient<Name>> {
  const {
    parentOrigin,
    developer,
    developerWorkspaceId,
    localEmulatorOrigin,
    fetch,
    writeFence,
    writes,
    repeatFence,
  } = options;
  if (
    options.scopeGuard &&
    ("allowedOperations" in options ||
      "scopes" in options ||
      "acceptUnverifiedOperations" in options ||
      "operations" in options)
  ) {
    throw new BridgeGuardError(
      "Declare scopes and handler operations when you compile the policy.",
    );
  }
  const policy = options.scopeGuard ?? compileManifestScopeGuard(options);
  const [verified, scopeGuard] = await Promise.all([verifySource(options), policy]);
  const { token, workspaceId, addonId, userId, backendUrl, reportsUrl, ptoUrl } = verified;
  const origins = serviceOrigins({
    backendUrl,
    reportsUrl,
    ptoUrl,
    parentOrigin,
    workspaceId,
    developer,
    developerWorkspaceId,
    localEmulatorOrigin,
  });
  const guardedFetch = createBridgeGuard({
    workspaceId,
    origins,
    scopeGuard,
    writes,
    ...latchFences({ fetch, writeFence, repeatFence }),
  });
  const { createClockifyClient } = await loadClient();
  const client = createClockifyClient({
    addonToken: () => token,
    maxRetries: addon.peerRetries,
    retryPolicy: false,
    requestId: false,
    userAgent: false,
    routing: {
      profile: "custom",
      allowCustomHttpsHosts: true,
      services: { regular: origins.api, reports: origins.reports },
    },
    fetch: guardedFetch,
  });
  const workspace = boundWorkspace<Name>(client.workspace(workspaceId), scopeGuard);
  return {
    client,
    workspace,
    origins,
    workspaceId,
    addonId,
    userId,
    allowedOperations: scopeGuard.allowedOperations,
    async run(fn) {
      try {
        return await fn(workspace);
      } catch (error) {
        return classifyClockifyFailure(error);
      }
    },
  };
}
