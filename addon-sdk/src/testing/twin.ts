import type { CompiledAddon, RuntimeEnv } from "../define";
import type { AddonInstance } from "../define/instance";
import { logAddonError } from "../clockify/clockify-observability";
import type { SqlDatabase } from "../stores/sql";
import { aimFaults, emulatorRefusals, sendAsPerson, type TwinEmulator } from "./emulator";
import { finishedJob } from "./finished-job";
import { EMULATOR_OPTIONS, knownOptions } from "./known-options";
import { databaseOn, virtualTime, type VirtualTime } from "./virtual-time";

const PARENT_ORIGIN = "https://app.clockify.me";
const HOUR_MS = 3_600_000;

export interface TwinReply {
  readonly status: number;
  // A test reads the reply's fields freely; a wrong guess fails the test, which is what it is for.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly body: any;
}

export interface OpenTwinOptions<E extends TwinEmulator> {
  readonly addon: CompiledAddon;
  /** `emulateAddon` from `@apet97/clockify115-testkit/addon`. */
  readonly emulate: (options: never) => E;
  /**
   * Options for `emulateAddon`, such as `role`, `now`, `timeZone` or `seed`. As in `checkInvariants`, `decisions`
   * defaults to `"model"`: a request that no recording covers is answered from the behaviour model.
   */
  readonly emulator?: Readonly<Record<string, unknown>>;
  /** Runtime options for the add-on, such as `codec`. */
  readonly env?: Omit<RuntimeEnv, "publicKey" | "fetch" | "db" | "parentOrigin">;
  /** Open a fresh, empty database. Leave it out for an add-on that stores nothing. */
  readonly database?: () => Promise<{ readonly db: SqlDatabase; close?(): unknown }>;
  /**
   * Stand between the add-on and Clockify, as in `checkInvariants`. Call `next` to reach the emulator; change or count
   * the request, change the answer, or never settle.
   */
  readonly transport?: (
    request: Request,
    next: (request: Request) => Promise<Response>,
  ) => Promise<Response>;
}

/** What a scheduled job did in `runSchedules`. */
export interface TwinRun {
  readonly job: string;
  /** How the run ended: `succeeded`, `failed` or `interrupted`. `skipped` and `refused` did not start. */
  readonly status: string;
  /** Why it did not start, such as `not-due`. */
  readonly reason?: string;
  readonly result?: unknown;
  readonly error?: string;
}

export interface Twin<E extends TwinEmulator> {
  /** The emulator, with its records in `clock.state`. */
  readonly clock: E;
  /** The running add-on, for `app.jobs`, `app.residualData` and the like. */
  readonly app: AddonInstance;
  /** The add-on's database, when it has one. */
  readonly db: SqlDatabase | undefined;
  /** Errors that the add-on reported, as text without tokens. */
  readonly errors: readonly string[];
  /**
   * The time that a handler reads from `ctx.now()`: the emulator's clock. It moves when something waits, not while
   * code runs. Each request adds one millisecond, so that no two come at the same time.
   */
  now(): number;
  /** Call a view (GET) or an action (POST) as the add-on's page does. `role` and `user` sign it for another member. */
  call(path: string, options?: Parameters<E["sendFromComponent"]>[1]): Promise<TwinReply>;
  /** Call the add-on with no token and no page headers, as a stranger does. */
  anonymous(path: string, init?: RequestInit): Promise<TwinReply>;
  /**
   * Act as the workspace owner on the emulated Clockify REST API, under `/workspaces/{id}`. The emulator sends the
   * webhooks of a change to the add-on before it answers.
   */
  user(method: string, path: string, body?: unknown): Promise<TwinReply>;
  /** Let time pass for Clockify and the add-on. Deliveries that are due by then are made on the way. */
  advance(ms: number): Promise<void>;
  /**
   * Start the scheduled jobs that are due at a time, and wait for each to end. `at` is an ISO instant or epoch
   * milliseconds, not before `now()`. Without it, one hour passes first.
   */
  runSchedules(options?: { readonly at?: string | number }): Promise<TwinRun[]>;
  /** Wait for a job subject to end and return its final state. */
  finished(subjectId: string): Promise<string | undefined>;
  close(): Promise<void>;
}

const jwt = /eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g;
const text = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(jwt, "[token]");

async function reply(response: Response): Promise<TwinReply> {
  const body = await response.text();
  try {
    return { status: response.status, body: body ? (JSON.parse(body) as unknown) : undefined };
  } catch {
    return { status: response.status, body };
  }
}

/** Run the named methods of an object on the test's clock, whoever calls them. */
function runOn(time: VirtualTime, target: object, names: readonly string[], before?: () => void) {
  const methods = target as Record<string, unknown>;
  for (const name of names) {
    const method = methods[name];
    if (typeof method === "function")
      methods[name] = (...args: unknown[]) => {
        before?.();
        return time.run(() => (method as (...args: unknown[]) => unknown).apply(target, args));
      };
  }
}

/** Calls of the emulator and of the add-on that make the add-on work. */
const EMULATOR_CALLS = [
  "fetch",
  "sendLifecycle",
  "sendComponent",
  "sendFromComponent",
  "sendWebhook",
  "act",
];
const ADDON_EVENTS = ["fetchHandler", "runSchedules", "replayWebhooks"];

/**
 * Start the add-on in this process against the Clockify emulator and install it. The add-on and the emulator share one
 * clock, which starts at the emulator's `now`: a pause of the add-on ends at once in real time and moves that clock.
 * The generated `tests/twin.ts` calls this with the project's add-on and store.
 */
export async function openTwin<E extends TwinEmulator>(
  options: OpenTwinOptions<E>,
): Promise<Twin<E>> {
  knownOptions("openTwin", options, [
    "addon",
    "emulate",
    "emulator",
    "env",
    "database",
    "transport",
  ]);
  knownOptions("startTwin", options.emulator, EMULATOR_OPTIONS);
  const { manifest } = await options.addon.compile();
  let app: AddonInstance | undefined;
  const emulate = options.emulate as (options: Record<string, unknown>) => E;
  const clock = emulate({
    manifest,
    role: "owner",
    decisions: "model",
    ...options.emulator,
    handler: (request: Request) =>
      app?.fetchHandler(request) ?? new Response(null, { status: 503 }),
  });
  aimFaults(clock);
  const time = await virtualTime(clock);
  runOn(time, clock, EMULATOR_CALLS);
  const asUser = clock.asUser.bind(clock);
  clock.asUser = (...args) => {
    const person = { ...asUser(...args) };
    runOn(time, person, ["fetch"]);
    return person;
  };
  const refusals = emulatorRefusals(clock);
  const errors: string[] = [];
  const opened = await options.database?.();
  const db = opened && databaseOn(time, opened.db);
  const close = async () => {
    await time.run(async () => app?.shutdown());
    await clock.close();
    time.close();
    await opened?.close?.();
  };
  const next = async (request: Request) => {
    const response = await clock.fetch(request);
    await refusals.read(response);
    return response;
  };
  const { env, transport } = options;
  try {
    app = await time.run(() =>
      options.addon.instantiate({
        ...env,
        now: env?.now ?? (() => time.addonNow()),
        parentOrigin: PARENT_ORIGIN,
        publicKey: clock.publicKeyPem,
        requestBudget: { shared: false, ...env?.requestBudget },
        fetch: (input, init) => {
          const request = new Request(input, init);
          return transport ? transport(request, next) : next(request);
        },
        db,
        onError: (error, context) => {
          const message = refusals.explain(text(error));
          errors.push(`${context.source}: ${message}`);
          (env?.onError ?? logAddonError)(
            message === text(error) ? error : new Error(message, { cause: error }),
            context,
          );
        },
      }),
    );
    const installed = await clock.sendLifecycle("INSTALLED");
    if (!installed.ok) throw new Error(`INSTALLED answered ${installed.status}.`);
  } catch (error) {
    await close();
    throw error;
  }
  const running = app;
  runOn(time, running, ADDON_EVENTS, () => time.event());
  const { forInstallation } = running.jobs;
  Object.assign(running.jobs, {
    forInstallation(...args: Parameters<typeof forInstallation>) {
      const jobs = { ...forInstallation(...args) };
      runOn(time, jobs, ["start"]);
      return jobs;
    },
  } satisfies Partial<typeof running.jobs>);
  const instant = (at: string | number) => {
    const ms = typeof at === "number" ? at : Date.parse(at);
    const wait = ms - time.now();
    if (!Number.isSafeInteger(wait) || wait < 0)
      throw new RangeError(
        `runSchedules needs a time at or after ${new Date(time.now()).toISOString()}, not ${JSON.stringify(at)}.`,
      );
    return wait;
  };
  return {
    clock,
    app: running,
    db,
    errors,
    now: () => env?.now?.() ?? time.addonNow(),
    async call(path, given) {
      knownOptions("twin.call", given, [
        "method",
        "body",
        "role",
        "user",
        "timezone",
        "theme",
        "language",
      ]);
      return reply(await clock.sendFromComponent(path, given));
    },
    anonymous: async (path, init) =>
      reply(await time.run(() => running.fetchHandler(new Request(manifest.baseUrl + path, init)))),
    async user(method, path, body) {
      const request = new Request(`${clock.url}/workspaces/${clock.workspaceId}${path}`, {
        method,
        headers: { "content-type": "application/json" },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      return reply(await sendAsPerson(clock, time, (sent) => clock.fetch(sent), request));
    },
    advance: (ms) => time.advance(ms),
    async runSchedules(given) {
      knownOptions("twin.runSchedules", given, ["at"]);
      await time.advance(given?.at === undefined ? HOUR_MS : instant(given.at));
      return time.run(async () => {
        const runs: TwinRun[] = [];
        for (const outcome of await running.runSchedules()) {
          const { job } = outcome;
          if (outcome.status !== "started") {
            runs.push({ job, status: outcome.status, reason: outcome.reason });
            continue;
          }
          const ended = await outcome.completion;
          runs.push({
            job,
            status: ended.status,
            ...("result" in ended && { result: ended.result }),
            ...("error" in ended && { error: refusals.explain(text(ended.error)) }),
          });
        }
        return runs;
      });
    },
    finished: (subjectId) =>
      time.run(() =>
        finishedJob(
          running,
          time,
          { workspaceId: clock.workspaceId, addonId: clock.addonId },
          subjectId,
        ),
      ),
    close,
  };
}
