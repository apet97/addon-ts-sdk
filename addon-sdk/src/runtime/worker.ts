import {
  AddonDefinitionError,
  OUTSIDE_LOCAL_ORIGIN,
  operatorVariables,
  type AddonInstance,
  type CompiledAddon,
} from "../define";
import { errorReporter } from "../define/context";
import { reportAddonError } from "../shared/addon";
import {
  addStrictTransportSecurity,
  toFetchResponse,
  withResponseHeaders,
} from "../shared/response-headers";
import { createD1Database, type D1DatabaseLike } from "../stores/d1";
import {
  configuration,
  configuredCodec,
  configuredStore,
  enabled,
  type Bindings,
  type RuntimeOptions,
} from "./shared";

export interface WorkerOptions extends RuntimeOptions {
  readonly d1Binding?: string;
}

export interface WorkerContext {
  waitUntil(task: Promise<unknown>): void;
}

const MINUTE_MS = 60_000;

function isD1(binding: unknown): binding is D1DatabaseLike {
  return (
    typeof binding === "object" &&
    binding !== null &&
    "prepare" in binding &&
    typeof binding.prepare === "function" &&
    "batch" in binding &&
    typeof binding.batch === "function"
  );
}

/** A single isolate can serve different bindings and origins. Failed startup must remain retryable. */
export function worker(compiled: CompiledAddon, options: WorkerOptions = {}) {
  const store = configuredStore(compiled, options, "worker");
  const { d1Binding = "DB" } = options;
  const onError = errorReporter(options.onError);
  const cache = new WeakMap<object, Map<string, Promise<AddonInstance>>>();
  const memory = {};

  function start(requestUrl: string | undefined, env: Bindings, early: object = {}) {
    const config = configuration(compiled, options, env, requestUrl);
    addStrictTransportSecurity(early, config.publicOrigin);
    const injected = options.db ?? options.stores?.db;
    const binding = injected || store === "memory" ? undefined : env[d1Binding];
    const bind = `Bind a D1 database to ${d1Binding} in wrangler.toml`;
    if (binding !== undefined && !isD1(binding))
      throw new AddonDefinitionError(`The ${d1Binding} binding is not a D1 database. ${bind}.`);
    if (
      !injected &&
      !binding &&
      store !== "memory" &&
      (store === "d1" ||
        !(options.allowEphemeralStorage ?? enabled(env, "ALLOW_EPHEMERAL_STORAGE")))
    )
      throw new AddonDefinitionError(
        store === "d1"
          ? `${bind}.`
          : `${bind}, or set ALLOW_EPHEMERAL_STORAGE=true to keep data in memory.`,
      );
    const owner = injected ?? binding ?? memory;
    const variables = options.variables ?? env;
    // Another value of an operator variable needs another instance. The key stays in this isolate's memory.
    const used = [
      OUTSIDE_LOCAL_ORIGIN,
      ...operatorVariables(compiled.definition.outside, compiled.definition.variables).map(
        ({ name }) => name,
      ),
    ];
    const key = JSON.stringify([config, used.map((name) => variables[name])]);
    const instances = cache.get(owner) ?? new Map<string, Promise<AddonInstance>>();
    cache.set(owner, instances);
    let pending = instances.get(key);
    if (!pending) {
      pending = compiled
        .instantiate({
          ...options,
          codec: configuredCodec(options.codec, env),
          ...config,
          variables,
          db: injected ?? (binding && createD1Database(binding)),
        })
        .catch((error: unknown) => {
          instances.delete(key);
          throw error;
        });
      instances.set(key, pending);
    }
    return pending;
  }

  return {
    async fetch(request: Request, env: object = {}, ctx?: WorkerContext): Promise<Response> {
      const early = {};
      try {
        const instance = await start(request.url, env as Bindings, early);
        return await instance.fetchHandler(request, ctx && ((task) => ctx.waitUntil(task)));
      } catch (error) {
        reportAddonError(onError, error, { source: "fetch-adapter" });
        return toFetchResponse(withResponseHeaders(early, { status: 503 }), request.method);
      }
    },
    /** Start due scheduled jobs from a cron trigger. The add-on origin comes from PUBLIC_BASE_URL. */
    async scheduled(
      event: { readonly scheduledTime?: number },
      env: object = {},
      ctx?: WorkerContext,
    ): Promise<void> {
      try {
        const instance = await start(undefined, env as Bindings);
        const { scheduledTime: planned } = event;
        await instance.runSchedules({
          // A cron trigger is planned for a full minute, however late it runs.
          now: planned && Math.floor(planned / MINUTE_MS) * MINUTE_MS,
          waitUntil: ctx && ((task) => ctx.waitUntil(task)),
        });
      } catch (error) {
        reportAddonError(onError, error, { source: "fetch-adapter" });
      }
    },
  };
}
