import type { CompiledAddon, RuntimeEnv } from "../define";
import type { AddonInstance } from "../define/instance";
import { redactClockifyError } from "../clockify/clockify-observability";
import { withOwnErrors } from "../shared/own-errors";
import type { SqlDatabase } from "../stores/sql";
import {
  aimFaults,
  emulatorRefusals,
  explainTimeouts,
  letPeopleWait,
  type TwinEmulator,
} from "./emulator";
import { reportedText, text } from "./error-text";
import { finishedJob } from "./finished-job";
import { EMULATOR_OPTIONS, ENV_OPTIONS, knownOptions } from "./known-options";
import { addPerson, type NewPerson } from "./new-person";
import { openLink } from "./open-link";
import { outsideReceiver, type OutsideReceiver } from "./outside";
import { refusalLog } from "./refusals";
import { watchUpdates, type UpdateLog } from "./updates";
import { databaseOn, virtualTime, type VirtualTime } from "./virtual-time";
import { watchTwin } from "./watcher";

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
  /**
   * Stands in for the add-on's outside services: `outside.calls` lists what the add-on sent, and a test replaces
   * `outside.answer`. Each variable of the add-on has an example value; set another one in `env.variables`.
   */
  readonly outside: OutsideReceiver;
  /** Errors that the add-on reported, as text without tokens. */
  readonly errors: readonly string[];
  /**
   * The updates of the add-on against the records of the emulator. `updates.lost` names each field that an update reset,
   * because its body left it out. The generated `startTwin` fails the test when there is one.
   */
  readonly updates: UpdateLog;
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
   * Open a link of `ctx.links.url`, a page or a feed, as a person without an account does, and return its content. With
   * `form`, send the form of the page: the values that its `submit` handler gets.
   */
  open(link: string, form?: object): Promise<TwinReply>;
  /**
   * Act as the workspace owner on the emulated Clockify REST API, under `/workspaces/{id}`. The emulator sends the
   * webhooks of a change to the add-on before it answers.
   */
  user(method: string, path: string, body?: unknown): Promise<TwinReply>;
  /**
   * Add a person to the workspace and return their ID. `manages` takes the IDs of people and of projects. To call the
   * add-on as this person, give the ID as `user` to `call`.
   */
  addPerson(person?: NewPerson): string;
  /** Let time pass for Clockify and the add-on. Deliveries that are due by then are made on the way. */
  advance(ms: number): Promise<void>;
  /**
   * Start the scheduled jobs that are due at a time, and wait for each to end. `at` is an ISO instant or epoch
   * milliseconds, not before `now()`. Without it, one hour passes first.
   */
  runSchedules(options?: { readonly at?: string | number }): Promise<TwinRun[]>;
  /**
   * Wait for a job subject to end and return its final state. Fails after 2 hours on the add-on's clock, and names the
   * known subject IDs when no job has this one.
   */
  finished(subjectId: string): Promise<string | undefined>;
  close(): Promise<void>;
}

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
  // The generated startTwin takes transport and env from its options and passes the others here.
  knownOptions("startTwin", options.emulator, EMULATOR_OPTIONS, ["transport", "env"]);
  knownOptions("env", options.env, ENV_OPTIONS);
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
  // Watch at the emulator itself, so that a transport hides no refusal of the add-on.
  const log = refusalLog();
  Object.assign(clock, { fetch: log.watch(clock.fetch) });
  const watched = watchTwin(clock);
  const updates = watchUpdates(clock);
  const time = await virtualTime(clock);
  const follow = explainTimeouts(clock);
  runOn(time, clock, EMULATOR_CALLS);
  const next = letPeopleWait(clock, time);
  const refusals = emulatorRefusals(clock);
  const errors: string[] = [];
  const opened = await options.database?.();
  const db = opened && databaseOn(time, opened.db);
  const outside = await outsideReceiver(
    options.addon.definition.outside,
    options.addon.definition.variables,
  );
  const close = async () => {
    await time.run(async () => app?.shutdown());
    await clock.close();
    time.close();
    await opened?.close?.();
    await outside.close();
  };
  const { env } = options;
  const transport = options.transport && log.standIns(options.transport);
  try {
    app = await time.run(() =>
      watched(options.addon).instantiate({
        ...env,
        variables: { ...outside.variables, ...env?.variables },
        now: env?.now ?? (() => time.addonNow()),
        parentOrigin: PARENT_ORIGIN,
        publicKey: clock.publicKeyPem,
        requestBudget: { shared: false, ...env?.requestBudget },
        fetch: async (input, init) => {
          const request = new Request(input, init);
          const response = await follow(request, () =>
            transport ? transport(request, next) : next(request),
          );
          await refusals.read(response);
          return response;
        },
        db,
        onError: withOwnErrors((error, context) => {
          const { source, request } = context;
          const message = refusals.explain(reportedText(error));
          errors.push(`${source}: ${message}`);
          if (!env?.onError)
            return console.error(
              `[clockify-addon] ${source}${request ? ` ${request.method} ${request.path}` : ""}: ${message}`,
            );
          const copy = redactClockifyError(error);
          const explained = refusals.explain(copy.message);
          env.onError(
            explained === copy.message ? copy : new Error(explained, { cause: copy }),
            context,
          );
        }),
      }),
    );
    const installed = await clock.sendLifecycle("INSTALLED");
    if (!installed.ok)
      throw new Error([`INSTALLED answered ${installed.status}.`, ...errors].join(" "));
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
    outside,
    errors,
    updates,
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
    open: async (link, form) =>
      reply(
        await time.run(() =>
          openLink((request) => running.fetchHandler(request), manifest.baseUrl, link, form),
        ),
      ),
    async user(method, path, body) {
      const request = new Request(`${clock.url}/workspaces/${clock.workspaceId}${path}`, {
        method,
        headers: { "content-type": "application/json" },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      return reply(await clock.fetch(request));
    },
    addPerson(person) {
      knownOptions("twin.addPerson", person, ["name", "role", "manages", "left"]);
      return addPerson(clock, person);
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
