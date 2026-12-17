import { resolveClockifyPublicOrigin } from "../clockify/clockify-public-origin";
import { DEVELOPER } from "../clockify115/origins";
import type { CompiledAddon, RuntimeEnv, Store } from "../define";
import { AddonDefinitionError } from "../define";
import { checkTarget } from "../define/definition";
import { requireParentOrigin } from "../define/common";

export interface RuntimeOptions extends RuntimeEnv {
  readonly publicBaseUrl?: string;
  readonly allowLocalRequestOrigin?: boolean;
  readonly allowEphemeralStorage?: boolean;
}

export type Bindings = Readonly<Record<string, unknown>>;

export function variable(env: Bindings, name: string): string | undefined {
  const value = env[name];
  if (value === undefined || value === "") return;
  if (typeof value !== "string") throw new TypeError(`Expected a string for ${name}.`);
  return value;
}

export function enabled(env: Bindings, name: string): boolean {
  const value = env[name];
  if (value === undefined || value === false || value === "false" || value === "0") return false;
  if (value === true || value === "true" || value === "1") return true;
  throw new TypeError(`Use true or false for ${name}.`);
}

export function configuration(
  addon: CompiledAddon,
  options: RuntimeOptions,
  env: Bindings,
  requestUrl?: string,
) {
  const publicBaseUrl =
    options.publicOrigin ??
    options.publicBaseUrl ??
    options.baseUrl ??
    variable(env, "PUBLIC_BASE_URL") ??
    addon.definition.baseUrl;
  const publicOrigin = resolveClockifyPublicOrigin({
    publicBaseUrl,
    requestUrl,
    allowLocalRequestOrigin:
      options.allowLocalRequestOrigin ?? enabled(env, "ALLOW_LOCAL_REQUEST_ORIGIN"),
  });
  const parentOrigin = requireParentOrigin(
    options.parentOrigin ?? variable(env, "CLOCKIFY_PARENT_ORIGIN"),
  );
  const developer = options.developer ?? enabled(env, "DEVELOPER_MODE");
  const developerParent = options.localEmulatorOrigin ?? DEVELOPER;
  if (developer !== (parentOrigin === developerParent))
    throw new AddonDefinitionError(
      developer
        ? `Use developer mode only with the parent origin ${developerParent}.`
        : `Set DEVELOPER_MODE=true for the parent origin ${developerParent}.`,
    );
  return { publicOrigin, parentOrigin, developer };
}

export function configuredStore(
  addon: CompiledAddon,
  options: RuntimeOptions,
  runtime: "node" | "worker",
): Store | undefined {
  const { definition } = addon;
  const store =
    options.store ?? definition.store ?? options.stores?.db.dialect ?? options.db?.dialect;
  checkTarget(definition.runtime, definition.store);
  if (definition.runtime && definition.runtime !== runtime)
    throw new AddonDefinitionError(
      `The add-on declares the ${definition.runtime} runtime but starts on ${runtime}. Start it from runtime/${definition.runtime}, or change runtime in the definition.`,
    );
  if (options.store && definition.store && definition.store !== options.store)
    throw new AddonDefinitionError(
      `The add-on declares the ${definition.store} store, but the runtime options select ${options.store}. Remove one of them.`,
    );
  checkTarget(runtime, store);
  return store;
}
