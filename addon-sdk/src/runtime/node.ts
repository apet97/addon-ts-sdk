import { lookup } from "node:dns/promises";
import { once } from "node:events";
import type { Server } from "node:http";
import { createClockifyRequestIdMiddleware } from "../clockify/clockify-observability";
import { createNodeHttpAddonServer } from "../adapters/node-http";
import { AddonDefinitionError, type CompiledAddon, type AddonInstance } from "../define";
import { errorReporter } from "../define/context";
import { JobAdmissionTimeoutError } from "../jobs/lifecycle";
import { DEFAULT_JOB_SHUTDOWN_WAIT_MS } from "../jobs/options";
import { SCHEDULE_TICK_MS } from "../define/schedules";
import { Addon, reportAddonError } from "../shared/addon";
import type { AddonRequest } from "../shared/request";
import { addStrictTransportSecurity, withResponseHeaders } from "../shared/response-headers";
import { createPostgresDatabase, type PgPoolLike } from "../stores/postgres";
import type { SqlDatabase } from "../stores/sql";
import {
  configuration,
  configuredCodec,
  configuredStore,
  enabled,
  variable,
  type Bindings,
  type RuntimeOptions,
} from "./shared";

export interface ServeOptions extends RuntimeOptions {
  readonly env?: Bindings;
  readonly port?: number;
  readonly host?: string;
  readonly listener?: boolean;
  readonly databasePath?: string;
  readonly databaseUrl?: string;
  readonly pool?: PgPoolLike;
  /** Start due scheduled jobs on a timer, or only when the application calls addon.runSchedules(). Default: timer. */
  readonly schedule?: "timer" | "manual";
}

export interface RunningAddon {
  readonly server: Server;
  readonly port: number;
  readonly url: string;
  readonly addon: AddonInstance;
  close(): Promise<void>;
}

function listenPort(value: number | string) {
  if (!/^\d+$/.test(String(value)) || Number(value) > 65535)
    throw new RangeError("PORT must be an integer between 0 and 65535.");
  return Number(value);
}

async function database(
  addon: CompiledAddon,
  options: ServeOptions,
  env: Bindings,
): Promise<SqlDatabase | undefined> {
  const configured = configuredStore(addon, options, "node");
  if (options.db || options.stores) return;
  const url = options.databaseUrl ?? variable(env, "DATABASE_URL");
  const store = configured ?? (options.pool || url ? "postgres" : "sqlite");
  if (store === "memory") return;
  if (store === "postgres") {
    if (options.pool) return createPostgresDatabase(options.pool);
    if (!url) throw new AddonDefinitionError("PostgreSQL requires a pool or DATABASE_URL.");
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url });
    return { ...createPostgresDatabase(pool), close: () => pool.end() };
  }
  const filename = options.databasePath ?? variable(env, "DATABASE_PATH") ?? ":memory:";
  if (
    !filename ||
    (filename === ":memory:" &&
      !(options.allowEphemeralStorage ?? enabled(env, "ALLOW_EPHEMERAL_STORAGE")))
  )
    throw new AddonDefinitionError(
      "Set DATABASE_PATH to a SQLite file, or set ALLOW_EPHEMERAL_STORAGE=true to keep data in memory until the process stops.",
    );
  const { createSqliteDatabase } = await import("../stores/sqlite.js");
  return createSqliteDatabase(filename);
}

async function closeServer(server: Server) {
  if (server.listening)
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
}

/** Start a Node listener. The caller retains ownership of injected pools and databases. */
export async function serve(
  compiled: CompiledAddon,
  options: ServeOptions = {},
): Promise<RunningAddon> {
  const { env = process.env, host = "127.0.0.1", listener = true } = options;
  const requested = listenPort(options.port ?? variable(env, "PORT") ?? 8080);
  const onError = errorReporter(options.onError);
  let instance: AddonInstance | undefined;
  const router = new (class extends Addon<null> {
    override async handle(request: AddonRequest) {
      return instance ? instance.handle(request) : withResponseHeaders(this, { status: 503 });
    }
  })(null);
  router.use(createClockifyRequestIdMiddleware({ trustIncoming: options.trustIncomingRequestId }));
  const server = createNodeHttpAddonServer(router, { maxBodyBytes: options.maxBodyBytes, onError });
  let owned: SqlDatabase | undefined;
  let closing: Promise<void> | undefined;
  let ticker: ReturnType<typeof setInterval> | undefined;
  function signal() {
    void close().catch((error) =>
      reportAddonError(onError, error, { source: "node-http-adapter" }),
    );
  }
  async function drain() {
    clearInterval(ticker);
    process.off("SIGINT", signal);
    process.off("SIGTERM", signal);
    const waitMs = instance
      ? (options.jobOptions?.shutdownWaitMs ?? DEFAULT_JOB_SHUTDOWN_WAIT_MS)
      : 0;
    const http = closeServer(server);
    const jobs = instance?.shutdown();
    let timer!: ReturnType<typeof setTimeout>;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        server.closeAllConnections();
        resolve();
      }, waitMs);
    });
    try {
      const [drain, listener] = await Promise.allSettled([jobs, Promise.race([http, deadline])]);
      const closeOwned = () => owned?.close?.();
      if (drain.status === "rejected" && drain.reason instanceof JobAdmissionTimeoutError) {
        void drain.reason.settled
          .then(closeOwned)
          .catch((error) => reportAddonError(onError, error, { source: "node-http-adapter" }));
        throw drain.reason;
      }
      await Promise.race([closeOwned(), deadline]);
      if (drain.status === "rejected") throw drain.reason;
      if (listener.status === "rejected") throw listener.reason;
    } finally {
      clearTimeout(timer);
    }
  }
  const close = () => (closing ??= drain());
  try {
    if (listener) {
      server.listen(requested, host);
      await once(server, "listening");
    }
    const address = server.address();
    const port = address && typeof address === "object" ? address.port : requested;
    const url = "http://" + (host.includes(":") ? "[" + host + "]" : host) + ":" + port;
    const config = configuration(compiled, options, env, url);
    addStrictTransportSecurity(router, config.publicOrigin);
    owned = await database(compiled, options, env);
    instance = await compiled.instantiate({
      variables: env,
      resolveHost: async (hostname) =>
        (await lookup(hostname, { all: true })).map(({ address }) => address),
      ...options,
      codec: configuredCodec(options.codec, env),
      ...config,
      db: owned ?? options.db,
    });
    if (listener) {
      process.once("SIGINT", signal);
      process.once("SIGTERM", signal);
    }
    const app = instance;
    // The check of the schedules also starts a set-up that has not finished.
    const checks = app.schedules.length > 0 || app.jobs.setup !== undefined;
    if ((options.schedule ?? "timer") === "timer" && checks) {
      const { now = Date.now } = options;
      const asked: number[] = [];
      let checking = false;
      // A check lasts until all due jobs have started. When the timer asks for another one meanwhile, that comes right
      // after it and keeps its time, so the periods stay in step with the timer.
      const tick = async () => {
        asked.push(now());
        if (checking) return;
        checking = true;
        for (let at = asked.pop(); at !== undefined && !closing; at = asked.pop()) {
          asked.length = 0;
          await app
            .runSchedules({ now: at })
            .catch((error: unknown) =>
              reportAddonError(onError, error, { source: "node-http-adapter" }),
            );
        }
        checking = false;
      };
      ticker = setInterval(() => void tick(), SCHEDULE_TICK_MS);
      ticker.unref();
      void tick();
    }
    return { server, port, url, addon: app, close };
  } catch (error) {
    await close();
    throw error;
  }
}
