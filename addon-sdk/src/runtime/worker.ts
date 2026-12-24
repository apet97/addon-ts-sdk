import {
  AddonDefinitionError,
  OUTSIDE_LOCAL_ORIGIN,
  operatorVariables,
  type AddonInstance,
  type CompiledAddon,
} from "../define";
import { errorReporter, type WaitUntil } from "../define/context";
import { reportAddonError } from "../shared/addon";
import {
  addStrictTransportSecurity,
  toFetchResponse,
  withResponseHeaders,
} from "../shared/response-headers";
import { createD1Database, type D1DatabaseLike } from "../stores/d1";
import {
  configuredStore,
  enabled,
  origins,
  readAll,
  secrets,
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

  /** The D1 database, or undefined for a store in memory. */
  function database(env: Bindings) {
    const binding = env[d1Binding];
    const bind = `Bind a D1 database to ${d1Binding} in wrangler.toml`;
    if (isD1(binding)) return binding;
    if (binding !== undefined)
      throw new AddonDefinitionError(`The ${d1Binding} binding is not a D1 database. ${bind}.`);
    if (store === "d1") throw new AddonDefinitionError(`${bind}.`);
    if (!(options.allowEphemeralStorage ?? enabled(env, "ALLOW_EPHEMERAL_STORAGE")))
      throw new AddonDefinitionError(
        `${bind}, or set ALLOW_EPHEMERAL_STORAGE=true to keep data in memory.`,
      );
    return;
  }

  /** The add-on for these bindings. `waitUntil` stands for the invocation, whose jobs have the queries that a start leaves. */
  async function start(
    requestUrl: string | undefined,
    env: Bindings,
    waitUntil?: WaitUntil,
    early: object = {},
  ) {
    const injected = options.db ?? options.stores?.db;
    const { publicOrigin: readOrigin, parent: readParent } = origins(
      compiled,
      options,
      env,
      requestUrl,
    );
    const { publicOrigin, parent, binding, codec, variables } = readAll({
      publicOrigin: () => {
        const origin = readOrigin();
        addStrictTransportSecurity(early, origin);
        return origin;
      },
      parent: readParent,
      binding: () => (injected || store === "memory" ? undefined : database(env)),
      ...secrets(compiled, options, env),
    });
    const config = { publicOrigin, ...parent };
    const owner = injected ?? binding ?? memory;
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
    let queriesOfStart: (() => number) | undefined;
    if (!pending) {
      const db = injected ?? (binding && createD1Database(binding));
      const before = db?.queries?.() ?? 0;
      queriesOfStart = () => (db?.queries?.() ?? 0) - before;
      pending = compiled.instantiate({ ...options, ...config, codec, variables, db });
      instances.set(key, pending);
      // Later requests wait for this start-up too. It has to go on when the client of this request leaves.
      waitUntil?.(pending.catch(() => {}));
    }
    try {
      const instance = await pending;
      if (waitUntil && queriesOfStart) instance.jobs.roomOf(waitUntil, queriesOfStart());
      return instance;
    } catch (error) {
      if (instances.get(key) === pending) instances.delete(key);
      throw error;
    }
  }

  return {
    /**
     * The add-on for these bindings, the one that `scheduled` uses. For what an operator does by hand on a deployed
     * add-on, such as `replayWebhooks`.
     */
    instance: (env: object = {}): Promise<AddonInstance> => start(undefined, env as Bindings),
    async fetch(request: Request, env: object = {}, ctx?: WorkerContext): Promise<Response> {
      const early = {};
      const waitUntil: WaitUntil | undefined = ctx && ((task) => ctx.waitUntil(task));
      try {
        const instance = await start(request.url, env as Bindings, waitUntil, early);
        return await instance.fetchHandler(request, waitUntil);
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
      const waitUntil: WaitUntil | undefined = ctx && ((task) => ctx.waitUntil(task));
      try {
        const instance = await start(undefined, env as Bindings, waitUntil);
        const { scheduledTime: planned } = event;
        await instance.runSchedules({
          // A cron trigger is planned for a full minute, however late it runs.
          now: planned && Math.floor(planned / MINUTE_MS) * MINUTE_MS,
          waitUntil,
        });
      } catch (error) {
        reportAddonError(onError, error, { source: "fetch-adapter" });
      }
    },
  };
}
