import type {
  AddonScopeName,
  AddonScopeOperation,
  AddonScopeOperationName,
  OperationPolicy,
} from "@apet97/clockify115-sdk/addon-scopes";
import {
  BridgeGuardError,
  compileManifestScopeGuard,
  type ManifestScopeGuard,
} from "../clockify115";
import { AddonDefinitionError } from "./common";
import { once } from "../shared/once";

const loadScopes = /* @__PURE__ */ once(() => import("@apet97/clockify115-sdk/addon-scopes"));

type OperationsWith<Status extends string> = {
  [K in AddonScopeOperationName]: OperationPolicy[K]["status"] extends Status ? K : never;
}[AddonScopeOperationName];

export type UnverifiedOperation = OperationsWith<"unverified">;
export type Uses = Exclude<AddonScopeOperationName, OperationsWith<"unreachable">>;
export type Allowed<A extends UnverifiedOperation> = Exclude<Uses, UnverifiedOperation> | A;

export interface OperationList<U extends Uses = Uses> {
  readonly uses?: readonly U[];
}

export interface PolicyInput {
  readonly scopes?: readonly AddonScopeName[];
  readonly acceptUnverifiedOperations?: readonly UnverifiedOperation[];
}

export interface Policy {
  readonly scopes: AddonScopeName[];
  guard(handler: OperationList): ManifestScopeGuard;
}

function policies(
  input: PolicyInput,
  handlers: readonly OperationList[],
  operations: readonly AddonScopeOperation[],
  requested: ReadonlySet<AddonScopeOperationName>,
): Policy {
  const catalog = new Map<AddonScopeOperationName, AddonScopeOperation["addonScope"]>();
  const selected = operations.filter((row) => {
    catalog.set(row.operation, row.addonScope);
    return requested.has(row.operation);
  });
  const accepted = new Set<AddonScopeOperationName>(input.acceptUnverifiedOperations);
  const required = new Map<AddonScopeName, string>();
  for (const operation of accepted) {
    if (catalog.get(operation)?.status !== "unverified")
      throw new AddonDefinitionError(
        `Only unverified operations can be opted in. Check ${operation}.`,
      );
  }
  for (const operation of requested) {
    const rule = catalog.get(operation);
    if (!rule) throw new AddonDefinitionError(`Unknown Clockify operation ${operation}.`);
    if (rule.status === "unreachable" || (rule.status === "unverified" && !accepted.has(operation)))
      throw new AddonDefinitionError(`Clockify operation ${operation} is ${rule.status}.`);
    if ("scope" in rule) required.set(rule.scope, operation);
  }
  const scopes = [...required.keys()].sort();
  if (input.scopes) {
    const explicit = new Set(input.scopes);
    const missing = scopes.filter((s) => !explicit.has(s)).map((s) => `${s} (${required.get(s)})`);
    const unused = input.scopes.filter((s) => !required.has(s));
    if (explicit.size !== input.scopes.length)
      throw new AddonDefinitionError("Duplicate manifest scope.");
    if (missing.length || unused.length)
      throw new AddonDefinitionError(
        [
          missing.length && `Missing scopes: ${missing.join(", ")}`,
          unused.length && `Unused scopes: ${unused.join(", ")}`,
        ]
          .filter(Boolean)
          .join(". "),
      );
  }
  const manifest = compileManifestScopeGuard({
    scopes,
    operations: selected,
    allowedOperations: [...requested],
    acceptUnverifiedOperations: [...accepted],
  });
  const guards = new Map<OperationList, ManifestScopeGuard>();
  for (const handler of new Set(handlers)) {
    const allowed = new Set<string>(handler.uses);
    const guard: ManifestScopeGuard = {
      allowedOperations: Object.freeze(
        manifest.allowedOperations.filter((name) => allowed.has(name)),
      ),
      allows: (name) => allowed.has(name),
      match(...args) {
        const route = manifest.match(...args);
        if (!allowed.has(route.operation))
          throw new BridgeGuardError("The handler cannot use this Clockify operation.");
        return route;
      },
    };
    guards.set(handler, Object.freeze(guard));
  }
  return { scopes, guard: (handler) => guards.get(handler)! };
}

export function compilePolicies(
  input: PolicyInput,
  handlers: readonly OperationList[],
  operations?: readonly AddonScopeOperation[],
) {
  for (const list of [
    input.acceptUnverifiedOperations,
    input.scopes,
    ...handlers.map(({ uses }) => uses),
  ]) {
    if (
      list !== undefined &&
      (!Array.isArray(list) || list.some((name) => typeof name !== "string"))
    )
      throw new AddonDefinitionError("Declare operations and scopes as arrays of names.");
  }
  const requested = new Set<AddonScopeOperationName>(
    handlers.flatMap((handler) => handler.uses ?? []),
  );
  if (operations || (!requested.size && !input.acceptUnverifiedOperations?.length))
    return policies(input, handlers, operations ?? [], requested);
  return loadScopes().then((peer) =>
    policies(input, handlers, peer.ADDON_SCOPE_OPERATIONS, requested),
  );
}
