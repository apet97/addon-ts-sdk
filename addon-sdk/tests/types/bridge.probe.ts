import { ADDON_SCOPE_OPERATIONS as operations } from "@apet97/clockify115-sdk/addon-scopes";
import type { ClockifySignatureParser } from "../../src/clockify/clockify-signature-parser";
import {
  compileManifestScopeGuard,
  createClockifyBridgeClient,
  type ManifestScopeGuard,
  type TokenSource,
} from "../../src/clockify115";

declare const parser: ClockifySignatureParser;
declare const tokenSource: TokenSource;
const base = { parser, tokenSource, parentOrigin: "https://app.clockify.me" };
const scopes = ["WORKSPACE_READ"] as const;
const allowedOperations = ["workspaces.get"] as const;
const claims = { workspaceId: "workspace", addonId: "addon", user: "viewer" };

async function _checkBridge() {
  const direct = await createClockifyBridgeClient({ ...base, scopes, allowedOperations });
  direct.workspace.workspaces.get();
  // @ts-expect-error An explicit list excludes other resources.
  void direct.workspace.projects.get;
  // @ts-expect-error An explicit list excludes other methods.
  void direct.workspace.workspaces.list;
  // @ts-expect-error The bridge has already bound the workspace.
  direct.workspace.workspaces.get({ workspaceId: "other" });
  const scopeGuard: ManifestScopeGuard<"workspaces.get"> = compileManifestScopeGuard({
    scopes,
    operations,
    allowedOperations,
  });
  const compiled = await createClockifyBridgeClient({ ...base, scopeGuard });
  const names: readonly "workspaces.get"[] = compiled.allowedOperations;
  compiled.workspace.workspaces.get();
  // @ts-expect-error The precompiled guard retains the declared operations.
  void compiled.workspace.workspaces.update;
  // @ts-expect-error A precompiled guard and a second policy cannot be mixed.
  createClockifyBridgeClient({ ...base, scopeGuard, scopes });
  const inferred = await createClockifyBridgeClient({ ...base, scopes: ["WORKSPACE_READ"] });
  inferred.workspace.workspaces.get();
  // @ts-expect-error A scope alone does not grant other resources.
  void inferred.workspace.projects;
  // @ts-expect-error A read scope cannot grant a write.
  void inferred.workspace.workspaces.update;
  const lazy = await compileManifestScopeGuard({ scopes, allowedOperations });
  const filtered = await createClockifyBridgeClient({ ...base, scopeGuard: lazy });
  // @ts-expect-error A lazy guard cannot add operations.
  filtered.run((ws) => ws.projects);
  const scopeOnly = await compileManifestScopeGuard({ scopes });
  const restricted = await createClockifyBridgeClient({ ...base, scopeGuard: scopeOnly });
  restricted.workspace.workspaces.get();
  // @ts-expect-error A scope-only guard excludes unrelated operations.
  void restricted.workspace.tags;
  const none = await createClockifyBridgeClient({ ...base, scopes, allowedOperations: [] });
  // @ts-expect-error An empty handler list grants no resource.
  void none.workspace.workspaces;
  // @ts-expect-error Supply the parser that verifies the credential.
  createClockifyBridgeClient({ tokenSource, scopes, parentOrigin: base.parentOrigin });
  // @ts-expect-error Plain claims are not a token source.
  createClockifyBridgeClient({ ...base, scopes, tokenSource: claims });
  return names;
}
