import type {
  AddonScope,
  AddonScopeName,
  AddonScopeOperation,
  AddonScopeOperationName,
} from "@apet97/clockify115-sdk/addon-scopes";
import { assertNever } from "../shared/assert-never";
import type { ServiceOrigins } from "./origins";

export class BridgeGuardError extends Error {
  override readonly name = "BridgeGuardError";
}

export interface ManifestScopeOptions {
  readonly scopes: readonly AddonScopeName[];
  /** Supply the peer's operation table for synchronous compilation. */
  readonly operations?: readonly AddonScopeOperation[];
  readonly allowedOperations?: readonly AddonScopeOperationName[];
  /** Only explicitly named handler operations can opt in. */
  readonly acceptUnverifiedOperations?: boolean | readonly AddonScopeOperationName[];
}

interface Route {
  readonly operation: AddonScopeOperationName;
  readonly write: boolean;
}

export interface ManifestScopeGuard {
  readonly allowedOperations: readonly AddonScopeOperationName[];
  allows(operation: string): boolean;
  /** Match a service-relative path within the verified workspace. */
  match(service: "regular" | "reports", method: string, path: string, workspaceId: string): Route;
}

function permitted(
  policy: AddonScope,
  scopes: ReadonlySet<AddonScopeName>,
  requested: boolean,
  accepted: boolean,
): boolean {
  switch (policy.status) {
    case "documented":
    case "recorded":
      if (scopes.has(policy.scope)) return true;
      if (requested) throw new BridgeGuardError("The manifest lacks a required scope.");
      return false;
    case "unreachable":
      if (requested) throw new BridgeGuardError("The requested operation is unreachable.");
      return false;
    case "unverified":
      if (requested && !accepted)
        throw new BridgeGuardError("The requested operation is unverified.");
      return requested;
    default:
      return assertNever(policy);
  }
}

function templates({ operation, path }: AddonScopeOperation): string[] {
  const template = path.replace(/\{(?:\w+Id|id)\}/g, "{id}");
  if (operation !== "approvals.submitWithType" && operation !== "approvals.submitForUserWithType") {
    return [template];
  }
  const types = ["TIMESHEET", "EXPENSE"];
  if (operation === "approvals.submitForUserWithType") types.push("TIMESHEET_AND_EXPENSE");
  return types.map((type) => template.slice(0, template.lastIndexOf("/") + 1) + type);
}

function manifestGuard(
  options: ManifestScopeOptions,
  operations: readonly AddonScopeOperation[],
): ManifestScopeGuard {
  const scopes = new Set(options.scopes);
  const requested = options.allowedOperations && new Set(options.allowedOperations);
  const accepted = options.acceptUnverifiedOperations;
  const routes = new Map<string, Route>();
  const allowed = new Set<AddonScopeOperationName>();
  for (const row of operations) {
    const { operation, method, service, addonScope } = row;
    if (requested && !requested.has(operation)) continue;
    const optedIn = accepted === true || (Array.isArray(accepted) && accepted.includes(operation));
    if (!permitted(addonScope, scopes, !!requested, optedIn)) continue;
    if (service === "audit") throw new BridgeGuardError("The bridge has no audit service.");
    if (allowed.has(operation)) throw new BridgeGuardError("Ambiguous Clockify operation.");
    const write =
      method !== "GET" && !("scope" in addonScope && addonScope.scope.endsWith("_READ"));
    const route = Object.freeze({ operation, write });
    for (const template of templates(row)) {
      const key = service + " " + method + " " + template;
      if (routes.has(key)) throw new BridgeGuardError("Ambiguous Clockify operation path.");
      routes.set(key, route);
    }
    allowed.add(operation);
  }
  if (requested && requested.size !== allowed.size)
    throw new BridgeGuardError("Unknown Clockify operation.");
  return Object.freeze({
    allowedOperations: Object.freeze([...allowed]),
    allows: (operation: string) => allowed.has(operation as AddonScopeOperationName),
    match(service: "regular" | "reports", method: string, path: string, workspaceId: string) {
      if (path.includes("{")) throw new BridgeGuardError("Invalid operation path.");
      if (path.startsWith("/workspaces/")) {
        const prefix = "/workspaces/" + workspaceId;
        if (path !== prefix && !path.startsWith(prefix + "/")) {
          throw new BridgeGuardError("The request is outside the Clockify workspace.");
        }
        path = "/workspaces/{id}" + path.slice(prefix.length);
      }
      const template = path
        .replace(/\/[\da-f]{24}(?=\/|$)/gi, "/{id}")
        .replace(/\/[1-9]\d{0,14}$/, "/{order}");
      const route = routes.get(service + " " + method + " " + template);
      if (!route) throw new BridgeGuardError("The Clockify operation is not permitted.");
      return route;
    },
  });
}

/** Compile a reusable manifest and handler policy. Inject the operation table for a synchronous result. */
export function compileManifestScopeGuard(
  options: ManifestScopeOptions & { readonly operations: readonly AddonScopeOperation[] },
): ManifestScopeGuard;
export function compileManifestScopeGuard(
  options: ManifestScopeOptions & { readonly operations?: undefined },
): Promise<ManifestScopeGuard>;
export function compileManifestScopeGuard(
  options: ManifestScopeOptions,
): ManifestScopeGuard | Promise<ManifestScopeGuard>;
export function compileManifestScopeGuard(
  options: ManifestScopeOptions,
): ManifestScopeGuard | Promise<ManifestScopeGuard> {
  const { operations, scopes, allowedOperations, acceptUnverifiedOperations } = options;
  if (
    !Array.isArray(scopes) ||
    (allowedOperations !== undefined && !Array.isArray(allowedOperations)) ||
    (operations !== undefined && !Array.isArray(operations))
  ) {
    throw new BridgeGuardError("Supply scopes and operations as arrays.");
  }
  if (operations) return manifestGuard(options, operations);
  const policy = {
    scopes: [...scopes],
    allowedOperations: allowedOperations?.slice(),
    acceptUnverifiedOperations:
      typeof acceptUnverifiedOperations === "boolean"
        ? acceptUnverifiedOperations
        : acceptUnverifiedOperations?.slice(),
  };
  return import("@apet97/clockify115-sdk/addon-scopes").then(({ ADDON_SCOPE_OPERATIONS }) =>
    manifestGuard(policy, ADDON_SCOPE_OPERATIONS),
  );
}

export interface BridgeGuardOptions {
  readonly workspaceId: string;
  readonly origins: ServiceOrigins;
  readonly scopeGuard: ManifestScopeGuard;
  readonly fetch?: typeof fetch;
  readonly writeFence?: () => Promise<void> | void;
}

function redirectMode(): "error" | "manual" {
  try {
    new Request("https://a.invalid", { redirect: "error" });
    return "error";
  } catch {
    return "manual";
  }
}

const TRANSPORT = Object.freeze({
  credentials: "omit",
  cache: "no-store",
  referrerPolicy: "no-referrer",
  redirect: redirectMode(),
} as const);

/** Bind the compiled policy to one workspace. A refused request throws before dispatch. */
export function createBridgeGuard({
  workspaceId,
  origins: { api, reports },
  scopeGuard,
  fetch: dispatch = globalThis.fetch,
  writeFence,
}: BridgeGuardOptions): typeof fetch {
  if (typeof workspaceId !== "string" || !/^[A-Za-z0-9_-]+$/.test(workspaceId))
    throw new BridgeGuardError("Invalid Clockify workspace.");
  return (input, init) => {
    let request: Request;
    try {
      request = new Request(input, { ...init, ...TRANSPORT });
    } catch {
      throw new BridgeGuardError("Invalid Clockify request.");
    }
    const address = request.url.split(/[?#]/, 1)[0];
    if (typeof input === "string" && input.split(/[?#]/, 1)[0] !== address) {
      throw new BridgeGuardError("Use a canonical Clockify request URL.");
    }
    const regular = address.startsWith(api + "/");
    if (!regular && !address.startsWith(reports + "/")) {
      throw new BridgeGuardError("The request is outside the Clockify services.");
    }
    const path = address.slice(regular ? api.length : reports.length);
    const route = scopeGuard.match(
      regular ? "regular" : "reports",
      request.method,
      path,
      workspaceId,
    );
    const send = async () => {
      if (request.signal.aborted) throw request.signal.reason;
      const res = await dispatch(request, TRANSPORT);
      if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
        res.body?.cancel().catch(() => {});
        throw new BridgeGuardError("The Clockify request must not follow redirects.");
      }
      return res;
    };
    if (route.write && writeFence && !request.signal.aborted) {
      const pending = writeFence();
      if (pending) return pending.then(send);
    }
    return send();
  };
}
