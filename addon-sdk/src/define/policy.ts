import type {
  AddonScopeName,
  AddonScopeOperation,
  AddonScopeOperationName,
  OperationPolicy,
} from "@apet97/clockify115-sdk/addon-scopes";
import { compileManifestScopeGuard, type ManifestScopeGuard } from "../clockify115";
import { AddonDefinitionError } from "./common";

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
  derive?: () => readonly AddonScopeName[],
): Policy {
  const catalog = new Map(operations.map((row) => [row.operation, row.addonScope]));
  const accepted = new Set<AddonScopeOperationName>(input.acceptUnverifiedOperations);
  const required = new Map<AddonScopeName, string>();
  for (const operation of accepted) {
    if (catalog.get(operation)?.status !== "unverified")
      throw new AddonDefinitionError(
        `Only unverified operations can be opted in. Check ${operation}.`,
      );
  }
  for (const { uses = [] } of handlers) {
    for (const operation of uses) {
      const rule = catalog.get(operation);
      if (!rule) throw new AddonDefinitionError(`Unknown Clockify operation ${operation}.`);
      if (
        rule.status === "unreachable" ||
        (rule.status === "unverified" && !accepted.has(operation))
      )
        throw new AddonDefinitionError(`Clockify operation ${operation} is ${rule.status}.`);
      if ("scope" in rule) required.set(rule.scope, operation);
    }
  }
  const scopes = [...(derive?.() ?? required.keys())].sort();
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
  const guards = new Map(
    handlers.map((handler) => [
      handler,
      compileManifestScopeGuard({
        scopes,
        operations,
        allowedOperations: handler.uses ?? [],
        acceptUnverifiedOperations: [...accepted],
      }),
    ]),
  );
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
  const names = handlers.flatMap((handler) => handler.uses ?? []);
  if (operations || (!names.length && !input.acceptUnverifiedOperations?.length))
    return policies(input, handlers, operations ?? []);
  return import("@apet97/clockify115-sdk/addon-scopes").then((peer) =>
    policies(
      input,
      handlers,
      peer.ADDON_SCOPE_OPERATIONS,
      () => peer.scopesForOperations(names).scopes,
    ),
  );
}
