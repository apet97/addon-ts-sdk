import { defineAddon, type CompiledAddon, type RuntimeEnv } from "../define";
import type { AddonInstance } from "../define/instance";
import type { AddonEvent } from "../define/observe";
import type { SqlDatabase, SqlMigration } from "../stores/sql";
import { aimFaults, emulatorRefusals, sendAsPerson } from "./emulator";
import { finishedJob } from "./finished-job";
import { checkSuite, EMULATOR_OPTIONS, knownOptions } from "./known-options";
import { INVARIANT_PROJECTION, projectionDifference, reconcileProjections } from "./projections";
import { databaseOn, virtualTime } from "./virtual-time";

const PARENT_ORIGIN = "https://app.clockify.me";
const HOUR_MS = 3_600_000;
const DEFAULT_RUNS = 20;
const DEFAULT_LENGTH = 12;
const DEFAULT_FAULT_RATE = 0.3;
/**
 * One process serves a run's database, so the budget that processes share through it has nothing to share. Its slots
 * follow the real clock, which stands still while a run waits.
 */
const REQUEST_BUDGET = { shared: false } as const;
/** Virtual time between steps, so the twin's per-second rate limit applies to each step rather than to the whole run. */
const STEP_MS = 1_000;
/** A bound on redelivery rounds while the world settles, so a misbehaving twin cannot loop forever. */
const MAX_REDELIVERY_ROUNDS = 1_000;
const MINUTE_MS = 60_000;
const DAY_MS = 24 * HOUR_MS;
/** A run's clock starts at most this far from the day or week boundary, or the clock change, that the seed chose. */
const NEAR_MINUTES = 180;
/** The Monday of a week in which none of the zones below changes its clocks. */
const PLAIN_MONDAY = Date.parse("2026-12-14T00:00:00Z");
/**
 * Where the user who installs the add-on may live, with the instants at which that zone's clocks change in 2026.
 * Clockify reads the `start` and `end` of a time-entry list as wall-clock time in the caller's zone, and an add-on's
 * installation token calls as the installing user (measured 2026-12-21 for callers in Europe/Belgrade and UTC, and
 * for one add-on, which the workspace owner installed). Other users' zones change no answer.
 */
const ZONES: readonly { readonly timeZone: string; readonly changes: readonly string[] }[] = [
  { timeZone: "UTC", changes: [] },
  { timeZone: "America/New_York", changes: ["2026-03-08T07:00:00Z", "2026-11-01T06:00:00Z"] },
  { timeZone: "America/Los_Angeles", changes: ["2026-03-08T10:00:00Z", "2026-11-01T09:00:00Z"] },
  { timeZone: "Europe/Belgrade", changes: ["2026-03-29T01:00:00Z", "2026-10-25T01:00:00Z"] },
  { timeZone: "Asia/Kolkata", changes: [] },
  { timeZone: "Pacific/Chatham", changes: ["2026-04-04T14:00:00Z", "2026-09-26T14:00:00Z"] },
];
const TESTKIT = "@apet97/clockify115-testkit/addon";
// The default database is Node-only. It loads through the package's own Node subpath, by name,
// so the portable `testing` entry never reaches node:sqlite or node:fs.
const SQLITE = "@apet97/clockify-addon-sdk/stores/sqlite";

/**
 * A fault the Clockify twin applies to the next matching request. See EmulatorFault in @apet97/clockify115-testkit.
 * Two kinds act on Clockify's deliveries to the add-on instead: `webhook-lost` drops a delivery and `webhook-repeat` sends it twice.
 * A twin fault hits only the add-on's own requests (`caller: "addon"`) unless it sets `caller`: `"user"` aims it at
 * `userFetch` requests and `"any"` at the next matching request from either.
 */
export type InvariantFault = { readonly kind: string; readonly remaining?: number } & Readonly<
  Record<string, unknown>
>;

/** The part of the testkit's add-on emulator that steps and invariants use. */
export interface InvariantEmulator {
  readonly workspaceId: string;
  readonly addonId: string;
  readonly userId: string;
  readonly url: string;
  readonly publicKeyPem: string;
  readonly settings: unknown;
  readonly scope: unknown;
  /** The twin's authoritative records, such as `entries`, `projects` and `users`. */
  readonly state: Readonly<Record<string, unknown>>;
  readonly fetch: typeof globalThis.fetch;
  /** Queue a twin fault. In checkInvariants it hits only the add-on's requests unless the fault sets `caller`. */
  inject(fault: InvariantFault): void;
  /** Drop the queued twin faults that match and return how many were dropped. */
  clearFaults?(match: (fault: InvariantFault) => boolean): number;
  /** Advance the twin's virtual clock and run its due deliveries. */
  advance(ms: number): Promise<void>;
  /** The twin's virtual time in epoch milliseconds. */
  now(): number;
  /**
   * Clockify's deliveries to the add-on and its workspace webhooks. `dueAt` is the virtual time of an attempt the
   * twin has scheduled, such as a redelivery after the add-on answered 429 or 5xx.
   */
  readonly events?: readonly {
    readonly id: string;
    readonly eventType: string;
    readonly status: string;
    readonly attempts: readonly unknown[];
    readonly dueAt?: number;
  }[];
  /** Every request the twin answered; `kind: "unknown"` marks one it has no recording for (HTTP 501). */
  readonly requests?: readonly {
    readonly method: string;
    readonly path: string;
    readonly action: string;
    readonly kind: string;
    /** Why the twin had no answer, on a request of the kind `unknown`. */
    readonly refusal?: { readonly reason: string };
  }[];
  asUser(
    userId: string,
    options: { readonly settings: unknown; readonly scope?: unknown },
  ): { readonly fetch: typeof globalThis.fetch };
  sendLifecycle(type: "INSTALLED" | "DELETED"): Promise<Response>;
  sendLifecycle(type: "STATUS_CHANGED", data: { readonly status: string }): Promise<Response>;
  sendLifecycle(
    type: "SETTINGS_UPDATED",
    data: {
      readonly settings: readonly {
        readonly id: string;
        readonly name: string;
        readonly value: unknown;
      }[];
    },
  ): Promise<Response>;
  sendComponent(path?: string, options?: Record<string, unknown>): Promise<Response>;
  sendFromComponent(
    path: string,
    options?: {
      readonly method?: "GET" | "POST";
      readonly body?: unknown;
      readonly role?: string;
      /** Sign the viewer token for this roster member instead of the emulator's user. */
      readonly user?: string;
    },
  ): Promise<Response>;
  sendWebhook(
    event: string,
    payload: unknown,
    options?: { readonly path?: string; readonly idempotencyKey?: string },
  ): Promise<Response>;
  close(): Promise<void>;
}

/** A seeded random source. The same seed gives the same choices. */
export interface InvariantRandom {
  /** A number from 0 inclusive to 1 exclusive. */
  next(): number;
  /** An integer from 0 to `below - 1`. */
  int(below: number): number;
  /** True with probability `p`. */
  chance(p: number): boolean;
  /** One item, or undefined for an empty list. */
  pick<T>(items: readonly T[]): T | undefined;
}

/** What a step or an invariant sees: the running add-on, its database and the Clockify twin. */
export interface InvariantWorld {
  readonly app: AddonInstance;
  readonly clock: InvariantEmulator;
  readonly db: SqlDatabase;
  readonly workspaceId: string;
  readonly addonId: string;
  readonly random: InvariantRandom;
  /** The seed of this run. Pass it as `seed` with `runs: 1` to replay the run. */
  readonly seed: number;
  /**
   * The time zone of the user who installed the add-on, which the seed chooses. Clockify reads the `start` and `end`
   * of a time-entry list in it, whoever the listed user is.
   */
  readonly timeZone: string;
  /**
   * The add-on's clock: what a handler reads from `ctx.now()` at this instant. It is the twin's clock (`clock.now()`)
   * plus each `laterMs` of a restart. It moves when something waits, not while code runs. Each
   * request adds one millisecond, so that no two come at the same time. A rule about "today" or "this week" takes the day from here.
   */
  now(): number;
  /** Errors the add-on reported through onError, as text without tokens. */
  readonly errors: readonly string[];
  /** Events the add-on reported through observe, in order. */
  readonly events: readonly AddonEvent[];
  /** Add a line to the run's trace, which a failure report shows. */
  note(text: string): void;
  /** Fetch as a person in the workspace, the owner by default, as the Clockify web app would. */
  userFetch(userId?: string): typeof globalThis.fetch;
  /** Let one virtual hour pass, as `advance` does, then start every scheduled job that is due and wait for each to end. */
  runSchedules(): Promise<readonly { readonly job: string; readonly status: string }[]>;
  /** Drop the next deliveries before they reach the add-on, as if Clockify gave up on them. */
  loseWebhooks(count?: number): void;
  /** Deliver each of the next deliveries twice with the same idempotency key, as a Clockify retry does. */
  repeatWebhooks(count?: number): void;
  /** Send a page action as the owner, or as another roster member with `user` and `role`, and return its response. */
  action(path: string, body?: unknown, as?: InvariantActor): Promise<Response>;
  /**
   * Stop the add-on and start a new instance on the same database, as a process restart.
   * With `crash`, the old instance is abandoned without waiting for its work, as when a process dies.
   * `laterMs` moves only the add-on's clock forward, for example past a job lease. The twin's clock stays, so its
   * tokens do not expire; use `advance` to move both.
   */
  restart(options?: { readonly crash?: boolean; readonly laterMs?: number }): Promise<void>;
  /** Let virtual time pass: move the twin's clock, and with it the add-on's, forward. */
  advance(ms: number): Promise<void>;
  /** Wait for a started job subject to end and return its final state. */
  finished(subjectId: string): Promise<string | undefined>;
}

/** A roster member who sends a page action. */
export interface InvariantActor {
  readonly user?: string;
  /** The role in the viewer token. The default is the emulator's role for its own user and `member` for another. */
  readonly role?: string;
}

/**
 * A business rule that must hold. Throw, or return false or a message, to report a violation.
 * A rule is checked once the world has settled: after every webhook redelivery Clockify would still make.
 */
export interface AddonInvariant {
  readonly name: string;
  readonly description?: string;
  /**
   * Also check the rule straight after each step, before Clockify redelivers the webhooks the add-on refused.
   * Only a rule that must hold at once, whatever Clockify retries later, sets it.
   */
  readonly immediate?: boolean;
  check(world: InvariantWorld): unknown;
}

/** Something that happens to the add-on: a user change, a delivery, a scheduled run. */
export interface InvariantStep {
  readonly name: string;
  /** The relative chance of choosing this step. The default is 1. */
  readonly weight?: number;
  run(world: InvariantWorld): unknown;
}

export interface InvariantUpgrade {
  /** The last migration version of the earlier release. Its installation and data exist before the upgrade. */
  readonly from: number;
  /** Store the earlier release's data, with its schema, before the upgrade runs. */
  before?(world: InvariantWorld): unknown;
  /** Rules that compare the upgraded data with what `before` stored. */
  readonly invariants?: readonly AddonInvariant[];
}

export interface CheckInvariantsOptions {
  readonly addon: CompiledAddon;
  /**
   * Rules checked after installation and after every step, once Clockify has made every webhook redelivery the twin
   * has scheduled (by default the measured gaps of 60 s, 11 min and 31 min after a refused attempt, then every 31 min
   * as the twin's own choice until the owner-stated 24-hour window after the first attempt closes). A rule with
   * `immediate` is also checked
   * before those redeliveries.
   */
  readonly invariants: readonly AddonInvariant[];
  /** Rules checked only after `settle`, when no work is pending. */
  readonly settled?: readonly AddonInvariant[];
  /** Rules checked after removal, besides the built-in removal rules. */
  readonly removed?: readonly AddonInvariant[];
  readonly steps: readonly InvariantStep[];
  /** Prepare each run after INSTALLED and before the first check, for example by saving settings. */
  setup?(world: InvariantWorld): unknown;
  /**
   * Stand between the add-on and the Clockify twin. Call `next` to reach the twin; rewrite its answer,
   * or never settle, to model a lost answer or a process that dies after Clockify took a request.
   */
  transport?(
    request: Request,
    next: (request: Request) => Promise<Response>,
    world: InvariantWorld,
  ): Promise<Response>;
  /** Finish pending work, for example by running the scheduled jobs, before the settled rules. */
  settle?(world: InvariantWorld): unknown;
  /** Faults the twin may apply before a step. Each is injected for one matching request unless it sets `remaining`. */
  readonly faults?: readonly InvariantFault[];
  /** The chance of injecting a fault before each step. The default is 0.3. */
  readonly faultRate?: number;
  /** Independent runs, each in a fresh workspace and database. The default is 20. */
  readonly runs?: number;
  /** Steps in each run. The default is 12. */
  readonly length?: number;
  /** The first run's seed. Run `n` uses `seed + n`. The default is 1. */
  readonly seed?: number;
  /** Also install an earlier release, store its data, upgrade and keep using the add-on. */
  readonly upgrade?: InvariantUpgrade;
  /** Check that removal deletes the installation and every row, in any table of the database, that holds the workspace's ID. The default is true. */
  readonly cleanup?: boolean;
  /** Runtime options for the add-on, such as `codec`. The harness supplies the key, fetch, database and parent origin. */
  readonly env?: Omit<RuntimeEnv, "publicKey" | "fetch" | "db" | "parentOrigin">;
  /**
   * Options for the testkit's emulateAddon, such as `seed`, `settings` or `now`, or a function of the run's seed and
   * of what the seed chose (`timeZone` and `now`) that returns them, for example records dated around `now`.
   * `decisions` defaults to `"model"`: a request no recording covers, such as adding a tag to an entry,
   * is answered from the behaviour model's observed outcomes instead of a local 501. Set `decisions: "recorded"` to
   * allow only recorded answers.
   *
   * Each run's seed also chooses `timeZone`, the installing user's time zone (UTC, America/New_York,
   * America/Los_Angeles, Europe/Belgrade, Asia/Kolkata or Pacific/Chatham, in turn), and `now`, where the twin's
   * clock starts: within three hours of a Monday 00:00 UTC or of a daylight-saving change of that zone. Clockify reads
   * the `start` and `end` of a time-entry list in the installing user's zone, so a window sent as UTC instants is
   * wrong in every zone but UTC; `timeEntriesIn` is right in all. Set `timeZone` or `now` here to pin one.
   */
  readonly emulator?:
    | Readonly<Record<string, unknown>>
    | ((seed: number, drawn: InvariantSetting) => Readonly<Record<string, unknown>>);
  /** Open a fresh, empty database for one run. The default, on Node, is SQLite in memory. */
  database?(): Promise<{ readonly db: SqlDatabase; close?(): unknown }>;
}

/** What a run's seed chooses for the Clockify twin. */
export interface InvariantSetting {
  /** The installing user's IANA time zone. */
  readonly timeZone: string;
  /** Where the twin's clock starts, as an ISO instant. */
  readonly now: string;
}

export type InvariantPhase = "install" | "step" | "settled" | "upgrade" | "uninstall";

export interface InvariantFailure {
  readonly invariant: string;
  readonly phase: InvariantPhase;
  /** Replay with `seed` and `runs: 1`. */
  readonly seed: number;
  /** The installing user's time zone in the failing run. */
  readonly timeZone: string;
  /** Where the twin's clock started in the failing run, as an ISO instant. */
  readonly startedAt: string;
  /** The step index within the run, from 0, when a step was the last thing that happened. */
  readonly step?: number;
  readonly message: string;
  /** Steps, faults and notes in order, ending at the failure. */
  readonly trace: readonly string[];
}

export interface InvariantReport {
  readonly ok: boolean;
  readonly seed: number;
  readonly runs: number;
  /** Invariant evaluations that passed or failed, across all runs. */
  readonly checks: number;
  /** The first failing run's first violation, if any. Property runs stop at the first counterexample. */
  readonly failures: readonly InvariantFailure[];
}

/** Built-in rules, also reported by name. */
export const INVARIANT_UNINSTALL_INSTALLATION = "uninstall removes the installation";
export const INVARIANT_UNINSTALL_DATA = "uninstall removes the add-on's rows";
export const INVARIANT_UPGRADE_INSTALLATION = "upgrade keeps the installation";

/** Group rules and steps for reuse across tests. It only checks the names. */
export function defineInvariants<const T extends Omit<CheckInvariantsOptions, "addon">>(
  suite: T,
): T {
  const names = new Set<string>();
  for (const rule of [
    ...suite.invariants,
    ...(suite.settled ?? []),
    ...(suite.removed ?? []),
    ...(suite.upgrade?.invariants ?? []),
  ]) {
    if (!rule.name.trim() || names.has(rule.name))
      throw new TypeError(`Give each invariant a unique name: ${JSON.stringify(rule.name)}.`);
    names.add(rule.name);
  }
  if (!suite.steps.length) throw new TypeError("Declare at least one step.");
  return suite;
}

/** Mulberry32: small, fast and deterministic. */
export function seededRandom(seed: number): InvariantRandom {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (below) => Math.floor(next() * below),
    chance: (p) => next() < p,
    pick: (items) => (items.length ? items[Math.floor(next() * items.length)] : undefined),
  };
}

/**
 * The time zone of the installing user and the start of the twin's clock that a seed chooses. Consecutive seeds take
 * the zones in turn. The clock starts near the Monday 00:00 UTC of a plain week, near a change of the zone's clocks,
 * or near the Monday 00:00 UTC that ends the week of such a change.
 */
function setting(seed: number): InvariantSetting {
  // Its own random source, so the steps a seed chooses do not depend on the setting.
  const random = seededRandom(seed ^ 0x7a6f6e65);
  const { timeZone, changes } = ZONES[(seed >>> 0) % ZONES.length]!;
  const anchors = [PLAIN_MONDAY];
  for (const change of changes.map((instant) => Date.parse(instant))) {
    const day = Math.floor(change / DAY_MS);
    // 1970-01-01 was a Thursday: day 0 is three days after a Monday.
    anchors.push(change, (day - ((day + 3) % 7) + 7) * DAY_MS);
  }
  const start = random.pick(anchors)! + (random.int(2 * NEAR_MINUTES) - NEAR_MINUTES) * MINUTE_MS;
  return { timeZone, now: new Date(start).toISOString() };
}

class Violation extends Error {}

function statementText(statement: SqlMigration["statements"][number]): string {
  if (typeof statement === "string") return statement;
  if ("sql" in statement && typeof statement.sql === "string") return statement.sql;
  return Object.values(statement).join("\n");
}

/** The tables that the add-on's own migrations create. */
export function migrationTables(migrations: readonly SqlMigration[] = []): string[] {
  const tables = new Set<string>();
  for (const migration of migrations)
    for (const statement of migration.statements)
      for (const match of statementText(statement).matchAll(
        /\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?([A-Za-z_][\w]*)/gi,
      ))
        tables.add(match[1]!);
  return [...tables];
}

const jwt = /eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g;
const text = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(jwt, "[token]");

/** What was going on when a run ended with an error: the phase, and words for the message. */
interface Doing {
  readonly phase: InvariantPhase;
  readonly what: string;
}

type Emulate = (options: Record<string, unknown>) => InvariantEmulator;

async function loadEmulator(): Promise<Emulate> {
  const name: string = TESTKIT;
  try {
    return ((await import(name)) as { emulateAddon: Emulate }).emulateAddon;
  } catch (error) {
    throw new Error(`Install ${TESTKIT.split("/").slice(0, 2).join("/")} to check invariants.`, {
      cause: error,
    });
  }
}

async function memoryDatabase() {
  const name: string = SQLITE;
  const { createSqliteDatabase } = (await import(name)) as typeof import("../stores/sqlite");
  const db = createSqliteDatabase(":memory:");
  return { db, close: () => db.close() };
}

function earlier(addon: CompiledAddon, from: number): CompiledAddon {
  const { definition } = addon;
  const migrations = (definition.migrations ?? []).filter(({ version }) => version <= from);
  if (migrations.length === (definition.migrations ?? []).length)
    throw new TypeError(`upgrade.from ${from} leaves no later migration to apply.`);
  // The earlier release keeps today's handlers. Its schema and data are what matter for the upgrade.
  return defineAddon({ ...definition, migrations } as unknown as Parameters<typeof defineAddon>[0]);
}

/** One trace line for each request the twin had no recording for, so a 501 names its operation and the reason. */
function unrecorded(clock: InvariantEmulator): string[] {
  const seen = new Set<string>();
  for (const { kind, action, method, path, refusal } of clock.requests ?? [])
    if (kind === "unknown")
      seen.add(
        `twin has no recording for ${action} (${method} ${path})` +
          (refusal ? `: ${refusal.reason}` : ""),
      );
  return [...seen];
}

/**
 * Run seeded property tests against the Clockify twin: install, random steps with injected faults, settle, remove.
 * Each run's seed also chooses the installing user's time zone and where the twin's clock starts; see `emulator`.
 * Each run checks every invariant after each step once the world has settled, and the built-in removal rules at the end.
 * Settling lets virtual time pass until the twin has made every webhook redelivery it scheduled, up to its last
 * attempt, as Clockify retries a delivery the add-on answered with 429, 5xx or an error. A rule with `immediate` is also
 * checked before that.
 * With `upgrade`, run 0 first installs the earlier release, stores its data and upgrades before the steps.
 */
export async function checkInvariants(options: CheckInvariantsOptions): Promise<InvariantReport> {
  checkSuite(options);
  const emulate = await loadEmulator();
  const runs = options.runs ?? DEFAULT_RUNS;
  const length = options.length ?? DEFAULT_LENGTH;
  const first = options.seed ?? 1;
  const rate = options.faultRate ?? DEFAULT_FAULT_RATE;
  const open = options.database ?? memoryDatabase;
  const manifest = (await options.addon.compile()).manifest;
  const weights = options.steps.map((step) => step.weight ?? 1);
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  if (!(totalWeight > 0)) throw new TypeError("Give at least one step a positive weight.");
  let checks = 0;
  const failures: InvariantFailure[] = [];

  for (let run = 0; run < runs && !failures.length; run++) {
    const seed = first + run;
    const random = seededRandom(seed);
    const trace: string[] = [];
    const errors: string[] = [];
    const events: AddonEvent[] = [];
    const storage = await open();
    let app: AddonInstance | undefined;
    const inbound = { lose: 0, repeat: 0 };
    const drawn = setting(seed);
    const chosen =
      typeof options.emulator === "function" ? options.emulator(seed, drawn) : options.emulator;
    knownOptions("emulator", chosen, EMULATOR_OPTIONS);
    const clock = emulate({
      manifest,
      role: "owner",
      decisions: "model",
      ...drawn,
      ...chosen,
      handler: async (request: Request) => {
        if (!app) return new Response(null, { status: 503 });
        time.event();
        const event = request.headers.get("clockify-webhook-event-type");
        if (event && inbound.lose > 0) {
          inbound.lose--;
          trace.push(`lost delivery of ${event}`);
          return new Response(null, { status: 200 });
        }
        if (event && inbound.repeat > 0) {
          inbound.repeat--;
          trace.push(`repeated delivery of ${event}`);
          await app.fetchHandler(request.clone());
        }
        return app.fetchHandler(request);
      },
    });
    // What the twin holds, which is the seed's choice unless the caller's emulator options replaced it.
    const installer = (
      clock.state.users as readonly { id: string; settings?: { timeZone?: string } }[] | undefined
    )?.find((user) => user.id === clock.userId);
    const timeZone = installer?.settings?.timeZone ?? drawn.timeZone;
    const startedAt = new Date(clock.now()).toISOString();
    aimFaults(clock);
    const refusals = emulatorRefusals(clock);
    // The add-on and the twin share one clock. A wait moves it at once, and a restart may shift the add-on's.
    const time = await virtualTime(clock);
    const db = databaseOn(time, storage.db);
    let later = 0;
    const now = options.env?.now ?? (() => time.addonNow() + later);
    const transport = options.transport;
    const reach = async (request: Request) => {
      const response = await clock.fetch(request);
      const reason = await refusals.read(response);
      if (reason) trace.push(reason);
      return response;
    };
    const outbound: typeof globalThis.fetch = (input, init) => {
      const request = new Request(input, init);
      return transport ? transport(request, reach, world) : reach(request);
    };
    const observe = options.env?.observe;
    const start = (addon: CompiledAddon) =>
      addon.instantiate({
        ...options.env,
        now,
        parentOrigin: PARENT_ORIGIN,
        publicKey: clock.publicKeyPem,
        fetch: outbound,
        db,
        requestBudget: { ...REQUEST_BUDGET, ...options.env?.requestBudget },
        observe: (event) => {
          events.push(event);
          observe?.(event);
        },
        onError: (error, context) =>
          errors.push(refusals.explain(`${context.source}: ${text(error)}`)),
      });
    const identity = { workspaceId: clock.workspaceId, addonId: clock.addonId };
    const world: InvariantWorld = {
      get app() {
        if (!app) throw new Error("The add-on is not running.");
        return app;
      },
      clock,
      db,
      ...identity,
      random,
      seed,
      timeZone,
      now,
      errors,
      events,
      note: (line) => trace.push(line),
      userFetch: (userId = clock.userId) => {
        const person = clock.asUser(userId, { settings: clock.settings, scope: clock.scope });
        return (input, init) =>
          sendAsPerson(clock, time, (request) => person.fetch(request), new Request(input, init));
      },
      async runSchedules() {
        await clock.advance(HOUR_MS);
        time.event();
        const outcomes = await world.app.runSchedules();
        const ended = [];
        for (const outcome of outcomes)
          ended.push({
            job: outcome.job,
            status:
              outcome.status === "started" ? (await outcome.completion).status : outcome.status,
          });
        return ended;
      },
      loseWebhooks(count = 1) {
        inbound.lose += count;
      },
      repeatWebhooks(count = 1) {
        inbound.repeat += count;
      },
      async action(path, body, as) {
        knownOptions("world.action", as, ["user", "role"]);
        return clock.sendFromComponent(path, {
          method: "POST",
          body: body ?? {},
          ...(as?.user !== undefined &&
            as.user !== clock.userId && { user: as.user, role: "member" }),
          ...(as?.role !== undefined && { role: as.role }),
        });
      },
      advance: (ms) => time.advance(ms),
      async restart(how = {}) {
        knownOptions("world.restart", how, ["crash", "laterMs"]);
        const { crash = false, laterMs = 0 } = how;
        const previous = world.app;
        app = undefined;
        if (crash) void previous.shutdown().catch(() => undefined);
        else await previous.shutdown();
        // Only the add-on's clock moves: the twin's credentials keep their own time.
        later += laterMs;
        trace.push(`${crash ? "crash" : "restart"}${laterMs ? ` ${laterMs} ms later` : ""}`);
        app = await start(options.addon);
      },
      finished: (subjectId) => finishedJob(world.app, time, identity, subjectId),
    };

    let doing: Doing = { phase: "install", what: "the installation" };
    let step: number | undefined;
    const failureTrace = (...extra: string[]) => [
      ...trace,
      ...errors.map((line) => `reported: ${line}`),
      ...unrecorded(clock),
      ...extra,
    ];
    const fail = (invariant: string, phase: InvariantPhase, message: string): never => {
      trace.push(`violated: ${invariant}`);
      failures.push({
        invariant,
        phase,
        seed,
        timeZone,
        startedAt,
        step,
        message,
        trace: failureTrace(),
      });
      throw new Violation(message);
    };
    const verify = async (rules: readonly AddonInvariant[], phase: InvariantPhase) => {
      for (const rule of rules) {
        checks++;
        let outcome: unknown;
        try {
          outcome = await rule.check(world);
        } catch (error) {
          fail(rule.name, phase, text(error));
        }
        if (outcome === false) fail(rule.name, phase, `${rule.name} does not hold.`);
        if (typeof outcome === "string" && outcome) fail(rule.name, phase, outcome);
      }
    };
    // Delivery attempts already named in the trace, so each redelivery and each abandoned delivery is listed once.
    const traced = new Map<string, number>();
    const describeDeliveries = () => {
      for (const event of clock.events ?? []) {
        const attempts = event.attempts.length;
        if (attempts < 2 && event.status !== "FAILED") continue;
        if (traced.get(event.id) === attempts) continue;
        traced.set(event.id, attempts);
        if (event.status === "FAILED")
          trace.push(`Clockify gave up on ${event.eventType} after ${attempts} attempts`);
        else
          trace.push(
            `Clockify redelivered ${event.eventType} (attempt ${attempts}, ${event.status.toLowerCase()})`,
          );
      }
    };
    /** Let virtual time pass, for every clock, until Clockify has no delivery attempt left to make. */
    const redeliver = async () => {
      doing = { ...doing, what: `the wait for Clockify's redeliveries after ${doing.what}` };
      for (let round = 0; round < MAX_REDELIVERY_ROUNDS; round++) {
        let due: number | undefined;
        for (const event of clock.events ?? [])
          if (
            event.dueAt !== undefined &&
            (event.status === "PENDING" || event.status === "RETRYING") &&
            (due === undefined || event.dueAt < due)
          )
            due = event.dueAt;
        if (due === undefined) return describeDeliveries();
        const elapsed = Math.max(0, due - clock.now());
        // A rate limit lasts its quota window or its Retry-After, not the half minute before Clockify redelivers.
        const lifted =
          clock.clearFaults?.(
            (fault) =>
              (fault.kind === "clockify-429" || fault.kind === "proxy-429") &&
              elapsed >= Math.max(STEP_MS, Number(fault.retryAfter ?? 0) * 1000),
          ) ?? 0;
        if (lifted)
          trace.push(
            `rate limit over before the redelivery: ${lifted} queued 429 fault(s) dropped`,
          );
        await world.advance(elapsed);
        describeDeliveries();
      }
      throw new Error(
        `Clockify's deliveries did not settle in ${MAX_REDELIVERY_ROUNDS} redelivery rounds.`,
      );
    };
    const immediate = options.invariants.filter((rule) => rule.immediate);
    /** Check the rules that opted in now, then let Clockify redeliver and check every rule. */
    const settled = async (rules: readonly AddonInvariant[], phase: InvariantPhase) => {
      await verify(immediate, phase);
      await redeliver();
      await verify(rules, phase);
    };
    const builtIn = async (
      name: string,
      phase: InvariantPhase,
      check: () => Promise<string | undefined>,
    ) => {
      checks++;
      const message = await check();
      if (message) fail(name, phase, message);
    };
    const expect = async (response: Promise<Response>, what: string) => {
      const { status } = await response;
      if (status >= 300) throw new Error(`${what} returned ${status}.`);
    };

    const play = async () => {
      if (options.upgrade && run === 0) {
        app = await start(earlier(options.addon, options.upgrade.from));
        trace.push(`install release with migrations up to ${options.upgrade.from}`);
        await expect(clock.sendLifecycle("INSTALLED"), "INSTALLED");
        doing = { phase: "upgrade", what: "upgrade.before" };
        await options.upgrade.before?.(world);
        doing = { phase: "upgrade", what: "the upgrade" };
        await app.shutdown();
        app = await start(options.addon);
        trace.push("upgrade");
        if (options.setup) await options.setup(world);
        await builtIn(INVARIANT_UPGRADE_INSTALLATION, "upgrade", async () =>
          (await world.app.stores.installations.load(clock.workspaceId, clock.addonId))
            ? undefined
            : "The upgraded add-on lost the installation.",
        );
        await settled([...(options.upgrade.invariants ?? []), ...options.invariants], "upgrade");
      } else {
        app = await start(options.addon);
        trace.push("install");
        await expect(clock.sendLifecycle("INSTALLED"), "INSTALLED");
        doing = { phase: "install", what: "setup" };
        if (options.setup) await options.setup(world);
        await settled(options.invariants, "install");
      }
      for (let index = 0; index < length; index++) {
        step = undefined;
        doing = { phase: "step", what: `the wait before step ${index}` };
        await clock.advance(STEP_MS);
        if (options.faults?.length && random.chance(rate)) {
          const fault = random.pick(options.faults)!;
          const remaining = fault.remaining ?? 1;
          if (fault.kind === "webhook-lost") inbound.lose += remaining;
          else if (fault.kind === "webhook-repeat") inbound.repeat += remaining;
          else clock.inject({ remaining, ...fault });
          trace.push(`fault ${JSON.stringify({ remaining, ...fault })}`);
        }
        let roll = random.next() * totalWeight;
        const picked = weights.findIndex((weight) => (roll -= weight) < 0);
        const chosen = options.steps[picked < 0 ? options.steps.length - 1 : picked]!;
        step = index;
        doing = { phase: "step", what: `step ${step}: ${chosen.name}` };
        trace.push(doing.what);
        await chosen.run(world);
        await settled(options.invariants, "step");
      }
      step = undefined;
      doing = { phase: "settled", what: "the end of the steps" };
      if (options.settle) {
        await clock.advance(STEP_MS);
        doing = { phase: "settled", what: "settle" };
        trace.push("settle");
        await options.settle(world);
      }
      await settled([...options.invariants, ...(options.settled ?? [])], "settled");
      // Each projection the add-on declares gets its rule, with no rule or settle of the add-on's own.
      const projections = options.addon.definition.projections ?? [];
      if (projections.length) {
        await builtIn(INVARIANT_PROJECTION, "settled", () =>
          reconcileProjections(world, projections),
        );
        for (const projection of projections)
          await builtIn(INVARIANT_PROJECTION, "settled", () =>
            projectionDifference(world, projection),
          );
      }
      doing = { phase: "uninstall", what: "the uninstall" };
      trace.push("uninstall");
      await expect(clock.sendLifecycle("DELETED"), "DELETED");
      if (options.cleanup !== false) {
        await builtIn(INVARIANT_UNINSTALL_INSTALLATION, "uninstall", async () =>
          (await world.app.stores.installations.load(clock.workspaceId, clock.addonId))
            ? "The installation is still stored after DELETED."
            : undefined,
        );
        await builtIn(INVARIANT_UNINSTALL_DATA, "uninstall", async () => {
          // Every table in the database's catalogue and any column holding the workspace's ID, not
          // only the tables the migrations declare with a workspace_id column.
          const left = Object.entries(
            await world.app.residualData({
              workspaceId: clock.workspaceId,
              addonId: clock.addonId,
            }),
          ).map(([table, count]) => `${table} (${count})`);
          return left.length
            ? `Rows of the removed workspace remain in ${left.join(", ")}.`
            : undefined;
        });
      }
      await verify(options.removed ?? [], "uninstall");
    };
    try {
      await time.run(play);
    } catch (error) {
      if (!(error instanceof Violation)) {
        const message = refusals.explain(text(error));
        failures.push({
          invariant: "the run completes",
          phase: doing.phase,
          seed,
          timeZone,
          startedAt,
          step,
          message: `${message} (during ${doing.what})`,
          trace: failureTrace(`error during ${doing.what}: ${message}`),
        });
      }
    } finally {
      await time.run(async () => app?.shutdown());
      await clock.close();
      time.close();
      await storage.close?.();
    }
  }
  return { ok: !failures.length, seed: first, runs, checks, failures };
}

/** Readable text for a report: each violation, the seed that replays it and its trace. */
export function formatInvariantReport(report: InvariantReport): string {
  if (report.ok) return `All invariants held: ${report.checks} checks in ${report.runs} runs.`;
  return report.failures
    .map(
      (failure) =>
        `Invariant "${failure.invariant}" failed in ${failure.phase}` +
        (failure.step === undefined ? "" : ` after step ${failure.step}`) +
        `: ${failure.message}\nReplay with seed ${failure.seed} and runs 1: the installing user is in ` +
        `${failure.timeZone} and Clockify's clock starts at ${failure.startedAt}.\n` +
        `Trace:\n  ${failure.trace.join("\n  ")}`,
    )
    .join("\n\n");
}

/** Throw with the formatted report unless every invariant held. */
export function assertInvariants(report: InvariantReport): void {
  if (!report.ok) throw new Error(formatInvariantReport(report));
}
