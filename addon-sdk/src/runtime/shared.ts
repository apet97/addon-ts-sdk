import {
  createClockifyAesGcmTokenCodec,
  createRotatingClockifyTokenCodec,
  type ClockifyTokenCodec,
} from "../clockify/clockify-installation-store";
import { resolveClockifyPublicOrigin } from "../clockify/clockify-public-origin";
import { redactClockifyError } from "../clockify/clockify-observability";
import { DEVELOPER } from "../clockify115/origins";
import type { CompiledAddon, RuntimeEnv, Store } from "../define";
import { AddonDefinitionError } from "../define";
import { checkTarget } from "../define/definition";
import { AddonStartError, requireParentOrigin } from "../define/common";
import { requireVariables } from "../define/outside";

export interface RuntimeOptions extends Omit<RuntimeEnv, "codec"> {
  /** Encrypts the stored tokens. A function runs at the start, which then names a wrong key with everything else that is wrong. */
  readonly codec?: ClockifyTokenCodec | (() => ClockifyTokenCodec);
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

/** Read every part of the configuration, so that one failed start names everything that is missing or wrong. */
export function readAll<T extends object>(parts: { readonly [K in keyof T]: () => T[K] }): T {
  const read: Partial<T> = {};
  const problems: string[] = [];
  for (const name in parts)
    try {
      read[name] = parts[name]();
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
  if (problems.length)
    throw new AddonStartError(
      problems.length > 1 ? ["The add-on does not start:", ...problems].join("\n- ") : problems[0],
    );
  return read as T;
}

/** The two origins of the add-on, each to read with `readAll`. */
export function origins(
  addon: CompiledAddon,
  options: RuntimeOptions,
  env: Bindings,
  requestUrl?: string,
) {
  return {
    publicOrigin: () =>
      resolveClockifyPublicOrigin({
        publicBaseUrl:
          options.publicOrigin ??
          options.publicBaseUrl ??
          options.baseUrl ??
          variable(env, "PUBLIC_BASE_URL") ??
          addon.definition.baseUrl,
        requestUrl,
        allowLocalRequestOrigin:
          options.allowLocalRequestOrigin ?? enabled(env, "ALLOW_LOCAL_REQUEST_ORIGIN"),
      }),
    parent: () => {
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
      return { parentOrigin, developer };
    },
  };
}

/** What both runtimes read beside the origins: the key of the stored tokens and the variables of the operator. */
export function secrets({ definition }: CompiledAddon, options: RuntimeOptions, env: Bindings) {
  const { codec, variables = env } = options;
  return {
    codec: () => {
      if (typeof codec !== "function") return configuredCodec(codec, env);
      try {
        return configuredCodec(codec(), env);
      } catch (error) {
        // The code of the add-on reads the key here, so its error can hold a part of it.
        throw error instanceof AddonDefinitionError ? error : redactClockifyError(error);
      }
    },
    variables: () => {
      requireVariables(definition.outside, variables, definition.variables);
      return variables;
    },
  };
}

/**
 * The codec of the add-on. With `ADDON_KEY_NEW`, 32 random bytes in base64, it reads with either key and writes with
 * the new one, and the start saves everything that is stored with the new key.
 */
function configuredCodec(
  codec: ClockifyTokenCodec | undefined,
  env: Bindings,
): ClockifyTokenCodec | undefined {
  const next = codec && variable(env, "ADDON_KEY_NEW");
  if (!next) return codec;
  const bytes = /^[A-Za-z0-9+/]{43}=$/.test(next.trim())
    ? Uint8Array.from(atob(next), (char) => char.charCodeAt(0))
    : undefined;
  if (bytes?.length !== 32)
    throw new AddonDefinitionError("ADDON_KEY_NEW must be 32 random bytes in base64.");
  let pending: Promise<ClockifyTokenCodec> | undefined;
  const load = () =>
    (pending ??= crypto.subtle
      .importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"])
      .then((key) => createClockifyAesGcmTokenCodec(key)));
  return createRotatingClockifyTokenCodec(
    {
      encode: async (...args) => (await load()).encode(...args),
      decode: async (...args) => (await load()).decode(...args),
    },
    codec,
  );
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
