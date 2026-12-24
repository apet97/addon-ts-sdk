import {
  OUTSIDE_LOCAL_ORIGIN,
  redefineAddon,
  type CompiledAddon,
  type RuntimeEnv,
} from "../define";
import type { AddonInstance } from "../define/instance";
import type { AddonEvent } from "../define/observe";
import type { SqlDatabase, SqlMigration } from "../stores/sql";
import { cloneOf } from "../shared/clone";
import { withOwnErrors } from "../shared/own-errors";
import {
  aimFaults,
  answeredOnly,
  emulatorRefusals,
  explainTimeouts,
  FAULT_HEADER,
  holdFaults,
  letPeopleWait,
  reasonOf,
} from "./emulator";
import { localWallClock, wallClockFormatter } from "../define/days";
import { passError, reportedText, text } from "./error-text";
import {
  bigRecords,
  declared,
  EVERYDAY_STEPS,
  type EVERYDAY_RECORDS,
  isPresent,
  joinSeeds,
  joinWorkspace,
  missingRecords,
  NotPossible,
  settingsOf,
  ordinaryRecords,
  People,
  type Everyday,
  usesApprovals,
} from "./everyday";
import { EVERYDAY_FAULTS, type Trouble } from "./everyday-faults";
import { finishedJob } from "./finished-job";
import { onlyDeclaredRoutes } from "./declared-routes";
import { checkSuite, EMULATOR_OPTIONS, knownOptions } from "./known-options";
import { progressReads } from "./job-progress";
import { addPerson, type NewPerson } from "./new-person";
import { operationAt } from "./operations";
import {
  failingServices,
  FIRST_REFUSED,
  SERVICE_FAULTS,
  watchMessages,
  type FirstMessage,
  type WatchedMessages,
} from "./messages";
import { watchWrites } from "./writes";
import { INVARIANT_PROJECTION, projectionDifference, reconcileProjections } from "./projections";
import { openLink } from "./open-link";
import type { InvariantRecords } from "./records";
import { outsideReceiver, type OutsideReceiver } from "./outside";
import { checkShowsIds, INVARIANT_NAMES, knownNames, pageWithIds } from "./shown-ids";
import {
  formatRefusal,
  isRefusal,
  refusalLog,
  type RefusalLog,
  type TwinRefusal,
} from "./refusals";
import { watchPlans, type PlanLimit } from "./plan-limits";
import { INVARIANT_EVENTS_TAKEN, refusedEvents } from "./refused-events";
import { watchUpdates } from "./updates";
import { databaseOn, followed, virtualTime } from "./virtual-time";
import { watchTwin, watchUntried } from "./watcher";

const PARENT_ORIGIN = "https://app.clockify.me";
const HOUR_MS = 3_600_000;
const DEFAULT_RUNS = 20;
const DEFAULT_LENGTH = 12;
const DEFAULT_FAULT_RATE = 0.3;
/** Default steps in a run, spread over its second half. In the first half the steps of the suite have the world alone. */
const DEFAULT_STEPS = 3;
/** How often the step beside a fault of deliveries or writes comes, each time with an entry of another length. */
const ENTRIES_IN_FAULT = 3;
/** Scheduled runs that the add-on gets to repair what a default fault broke. */
const REPAIR_RUNS = 3;
/**
 * One process serves a run's database, so the budget that processes share through it has nothing to share. Its slots
 * follow the real clock, which stands still while a run waits.
 */
/** What the report calls a request to an outside service, where a write to Clockify has its operation. */
const REQUEST = "request";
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
 * Where the user who installs the add-on may live. Clockify reads the `start` and `end` of a time-entry list as wall-clock time in the caller's zone, and an add-on's
 * installation token calls as the installing user (measured 2026-12-21 for callers in Europe/Belgrade and UTC, and
 * for one add-on, which the workspace owner installed). Other users' zones change no answer.
 */
const ZONES = [
  "UTC",
  "America/New_York",
  "America/Los_Angeles",
  "Europe/Belgrade",
  "Asia/Kolkata",
  "Pacific/Chatham",
];
/** The year in which the runs start. */
const YEAR = [Date.parse("2026-01-01T00:00:00Z"), Date.parse("2027-01-01T00:00:00Z")] as const;
const changesOf = new Map<string, readonly number[]>();
/** The instants at which the clocks of a zone change in that year. Throws for an unknown zone. */
function clockChanges(timeZone: string): readonly number[] {
  const known = changesOf.get(timeZone);
  if (known) return known;
  const format = wallClockFormatter(timeZone);
  const offset = (at: number) => localWallClock(format, at) - at;
  const changes: number[] = [];
  for (let day = YEAR[0]; day < YEAR[1]; day += DAY_MS) {
    let [before, after] = [day, day + DAY_MS];
    if (offset(before) === offset(after)) continue;
    while (after - before > MINUTE_MS) {
      const middle = before + Math.floor((after - before) / (2 * MINUTE_MS)) * MINUTE_MS;
      if (offset(middle) === offset(before)) before = middle;
      else after = middle;
    }
    changes.push(after);
  }
  changesOf.set(timeZone, changes);
  return changes;
}
/** The plan tiers in rising order. A trial has the features of PRO. */
const PLANS = ["FREE", "BASIC", "STANDARD", "PRO", "ENTERPRISE"];
const ROLES = ["owner", "admin"] as const;
/** The yen has no decimals. */
const CURRENCIES = ["USD", "EUR", "JPY"];
const WEEK_STARTS = ["MONDAY", "SUNDAY", "SATURDAY"] as const;
/** Zones behind UTC, ahead of it with a clock change, and ahead by a part of an hour. */
const PROCESS_ZONES = ["UTC", "America/Los_Angeles", "Europe/Belgrade", "Asia/Kolkata"];
/** Where a mistake that needs nothing special of the world still shows. A failure is reported as near to it as it can be. */
const PLAINEST: InvariantSetting = {
  timeZone: "UTC",
  // A Wednesday noon, far from a day, week or clock change.
  now: "2026-12-16T12:00:00.000Z",
  role: "owner",
  plan: "ENTERPRISE",
  currency: "USD",
  weekStart: "MONDAY",
  workspaceWeekStart: "MONDAY",
  processTimeZone: "UTC",
};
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
  readonly state: InvariantRecords;
  readonly fetch: typeof globalThis.fetch;
  /** What the twin holds now: the caller's role and zone, the plan and the currencies. */
  environment(): {
    readonly role: string;
    readonly plan: string;
    readonly timeZone: string | null;
    readonly currencies: readonly { readonly code: string; readonly isDefault: boolean }[];
  };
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
    readonly requestBody: string;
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
  /**
   * What the twin could not base on a recording. A `delivery` is an event with a body that the twin made up, or one that
   * it sent or left out by its own choice. `event` is null when no recording shows the events of the change.
   */
  unrecorded?(): readonly (
    | { readonly kind: "request" }
    | {
        readonly kind: "delivery";
        readonly event: string | null;
        readonly change: string;
        readonly reason: string;
      }
  )[];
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
  /** What stands in for the outside services of the add-on: the calls of this run, and how it answers. */
  readonly outside: OutsideReceiver;
  readonly workspaceId: string;
  readonly addonId: string;
  readonly random: InvariantRandom;
  /** The seed of this run. Pass it as `seed` with `runs: 1` to replay the run. */
  readonly seed: number;
  /**
   * The world of this run, as the twin and the process hold it: what the seed chose, unless the suite's `setting` or
   * `emulator` options replaced it. Clockify reads the `start` and `end` of a time-entry list in `timeZone`, the
   * installing user's zone, whoever the listed user is.
   */
  readonly setting: InvariantSetting;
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
  /**
   * Fetch as a person in the workspace, the owner by default, as the Clockify web app would. It throws when the twin has
   * no measured answer (HTTP 501), so the run fails and names the request: change the step to one that Clockify's
   * recordings cover.
   */
  userFetch(userId?: string): typeof globalThis.fetch;
  /**
   * The IDs of the people who can log time now: they are in the workspace and have no running timer. A step that lets
   * somebody act chooses here, because `clock.state.users` also holds a person who left.
   */
  people(): readonly string[];
  /**
   * Add a person to the workspace and return their ID, as `twin.addPerson` does. No webhook comes. The change
   * `workspaces.joinUser` of the testkit's `act` sends `USER_JOINED_WORKSPACE` for this ID.
   */
  addPerson(person?: NewPerson): string;
  /**
   * The person submits the week (or the other approval period of the workspace) that holds the instant `at`, and an
   * admin approves it. From then on Clockify refuses a change of its entries with 403, code 4005. The result is `false`
   * when nothing was approved: the plan is below STANDARD, the week has a request already, or the emulator has no
   * recording of it, as for a person whose week starts on Sunday. Then return from the step.
   */
  approve(userId: string, at: number): Promise<boolean>;
  /**
   * An admin sets the lock date of the workspace. From then on Clockify refuses a member's change of an entry that
   * starts before it with 403, code 1003. An admin and the owner can still change it. Without a date, the lock goes. The
   * result is `false` on a plan below STANDARD, which has no lock.
   */
  lock(until?: number): boolean;
  /**
   * Whether the harness made the record, for its default steps or as an ordinary record of a workspace. A rule about
   * the records that the add-on or the suite made leaves these out.
   */
  everyday(recordId: string): boolean;
  /** Let one virtual hour pass, as `advance` does, then start every scheduled job that is due and wait for each to end. */
  runSchedules(): Promise<readonly { readonly job: string; readonly status: string }[]>;
  /** Drop the next deliveries before they reach the add-on, as if Clockify gave up on them. */
  loseWebhooks(count?: number): void;
  /** Deliver each of the next deliveries twice, each time with its own idempotency key, as a Clockify retry does. */
  repeatWebhooks(count?: number): void;
  /**
   * Send a page action as the installing user, or as another person of the workspace, and return its response. It throws
   * when the add-on declares no action with this path, so a wrong path fails the run, and when `as` names nobody.
   */
  action(path: string, body?: unknown, as?: InvariantActor): Promise<Response>;
  /** Open a link of `ctx.links.url` as a person without an account does. With `form`, send the form of the page. */
  open(link: string, form?: object): Promise<Response>;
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
  /**
   * Say how many records the rule that runs now compared, and what kind of record it needs: `world.compared(long.length,
   * "an entry longer than the threshold")`. Every rule calls it. A rule that compared nothing in all runs proves
   * nothing, so the report is not `ok` and names what was missing.
   */
  compared(count: number, what: string): void;
}

/** A step, a fault or a group of records that the harness adds to every suite. */
export type DefaultName =
  | "the ordinary records of a workspace"
  | "one big workspace"
  | "a person logs an entry"
  | "a person starts a timer and stops it"
  | "a person deletes an entry and restores it"
  | "a person splits an entry"
  | "a person edits an entry to nothing and back"
  | "a person duplicates an entry"
  | "a person moves an entry to another project and day"
  | "a person logs an entry over midnight"
  | "an admin sets a project's rate to 0 or back"
  | "an admin saves the settings without a change"
  | "a project loses its client, its task and its members"
  | "a new member joins and logs time"
  | "the installing user changes the time zone and the week start"
  | "a week passes"
  | "a month passes"
  | "a year passes"
  | "the add-on is down for three weeks"
  | "the add-on is down for ten weeks"
  | "one operation fails while the others work"
  | "the requests of one record fail"
  | "Clockify refuses a write"
  | "Clockify limits the rate of writes for a second"
  | "Clockify hangs on a read"
  | "a delivery comes late"
  | "a delivery comes twice"
  | "a delivery never comes"
  | "two deliveries come in the wrong order"
  | "two deliveries come at the same time"
  | "a new entry is not found at first"
  | "a person edits the entry while its delivery is on the way"
  | "a person edits the entry while a 429 is waited out"
  | "a person edits the entry after a write whose answer got lost"
  | "a record goes while a list is read"
  | "a record goes while a list is read, and the second look fails"
  | "the process stops in the middle of a job"
  | "an outside service refuses a message"
  | "an outside service is down"
  | "an outside service asks to wait"
  | "the answer of an outside service gets lost"
  | "a person changes an entry while an outside service answers"
  | "an admin decides on a request while an outside service answers"
  | "an outside service refuses the first of several messages";

/** What an author says about a default step or fault: how often it comes, or why it never does. */
export type DefaultChoice =
  | {
      /** How often it comes for each time that another default comes: a whole number from 1. */
      readonly weight: number;
    }
  | {
      /** Why the add-on leaves it out. The report shows the reason. */
      readonly leaveOut: string;
    };

/** A person of the workspace who sends a page action: one with this ID, one with this role, or both. */
export interface InvariantActor {
  /** The ID of an active member of the emulator's workspace. The token names the role that the workspace gives them. */
  readonly user?: string;
  /** Someone who holds this role. The emulator adds a person when nobody has it. With `user`, that person must hold it. */
  readonly role?: "owner" | "admin" | "team_manager" | "project_manager" | "member";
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
  /**
   * For a rule in `settled`: Clockify's deliveries alone keep it, without a scheduled job. So it is also checked after a
   * default step that changes an entry, before a job can repair what a late, repeated or reordered delivery broke.
   */
  readonly delivered?: boolean;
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
   * has scheduled. Clockify makes four: after the measured gaps of 60 s, 11 min and 31 min, and the last one after a
   * gap of 72 hours, which its help page documents and no recording shows. A rule with `immediate` is also checked
   * before those redeliveries.
   */
  readonly invariants: readonly AddonInvariant[];
  /** Rules checked only after `settle` and the reconcile of each projection, when no work is pending. */
  readonly settled?: readonly AddonInvariant[];
  /** Rules checked after removal, besides the built-in removal rules. */
  readonly removed?: readonly AddonInvariant[];
  readonly steps: readonly InvariantStep[];
  /**
   * Each page that shows IDs on purpose, by its path, with the reason:
   * `{ "/settings": "The form asks for the ID of a project" }`. No other page may show the ID of a person, a project, a
   * client, a task, a tag or a group that has a name. The report and the proposal show the reason.
   */
  readonly showsIds?: Readonly<Record<string, string>>;
  /**
   * The harness adds steps, records and faults of its own, which follow from the add-on's operations, events and jobs.
   * Each run has three default steps in its second half, every second one with a default fault. The rules are
   * checked when the fault is over and the add-on has had its redeliveries, its scheduled jobs and `settle`. The
   * default steps change only records that the harness made. Give a default a weight here, or leave it out with a reason.
   */
  readonly defaults?: { readonly [Name in DefaultName]?: DefaultChoice };
  /**
   * Why no run makes a write that a handler declares in `uses`, by the handler and the operation:
   * `{ "jobs.close timeEntries.update": "The emulator has no answer to it." }`. Without the reason the check fails. An
   * outside service that gets data counts too: `outside.mail request`. None is asked for in a suite without
   * `invariants`, or with a receiver of its own in `env.variables`, where the world sees no request.
   */
  readonly untriedWrites?: Readonly<Record<string, string>>;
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
  /**
   * Finish pending work before the settled rules, for example with several runs of the scheduled jobs. Without it, the
   * scheduled jobs run once more when a settled rule does not hold yet. A projection needs none: its hourly job runs
   * after this.
   */
  settle?(world: InvariantWorld): unknown;
  /**
   * Faults the twin may apply before a step. Each is injected for one matching request unless it sets `remaining`. One
   * that no request has met waits for a later step: it never hits what a rule opens.
   */
  readonly faults?: readonly InvariantFault[];
  /** The chance of a fault before each step, and of one of an outside service for each message. The default is 0.3. */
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
   * Options for the testkit's emulateAddon, such as `seed` or `settings`, or a function of the run's seed and of the
   * run's world (see `setting`) that returns them, for example records dated around `drawn.now`. They are given to
   * the twin after the world, so `role`, `plan`, `currency`, `timeZone` or `now` here replaces the world's, and so do
   * `settings.weekStart` and the week start of the installing user in `seed.memberProfiles` or `seed.users`. A value in `setting` goes before both.
   * `decisions` defaults to `"model"`: a request no recording covers is answered from the behaviour model's observed
   * outcomes instead of a local 501. Set `decisions: "recorded"` to allow only recorded answers.
   */
  readonly emulator?:
    | Readonly<Record<string, unknown>>
    | ((seed: number, drawn: InvariantSetting) => Readonly<Record<string, unknown>>);
  /**
   * Hold a part of the world at one value in every run. Without it, each run's seed chooses the whole
   * {@link InvariantSetting}, and a failure names it. Hold a value only when the add-on does not claim to support
   * the others, or to replay one world.
   */
  readonly setting?: Partial<InvariantSetting>;
  /** Open a fresh, empty database for one run. The default, on Node, is SQLite in memory, also for an add-on with the memory store. */
  database?(): Promise<{ readonly db: SqlDatabase; close?(): unknown }>;
}

/**
 * The world of one run, which the run's seed chooses. Consecutive seeds take the values of each part in turn, each
 * part in its own order, so a mistake that shows for one value only is found within as many runs as the part has
 * values.
 */
export interface InvariantSetting {
  /**
   * The installing user's IANA time zone: UTC, America/New_York, America/Los_Angeles, Europe/Belgrade, Asia/Kolkata
   * or Pacific/Chatham. Clockify reads the `start` and `end` of a time-entry list in it, so a window sent as UTC
   * instants is wrong in every zone but UTC; `timeEntriesIn` is right in all.
   */
  readonly timeZone: string;
  /**
   * Where the twin's clock starts, as an ISO instant: within three hours of a Monday 00:00 UTC or of a
   * daylight-saving change of `timeZone`, also when `setting` or an `emulator` object holds that zone. A function in
   * `emulator` gets this instant, so a zone that it returns changes nothing here.
   */
  readonly now: string;
  /** The role of the installing user, who is the workspace owner or an admin. Only they can install an add-on. */
  readonly role: "owner" | "admin";
  /**
   * The workspace's plan: FREE, BASIC, STANDARD, PRO or ENTERPRISE, or TRIAL, which has the features of PRO. Only
   * plans at or above the manifest's `minimalSubscriptionPlan` are chosen.
   */
  readonly plan: string;
  /** The code of the workspace's default currency: USD, EUR or JPY, which has no decimals. */
  readonly currency: string;
  /**
   * The installing user's first day of the week (`settings.weekStart` of `users.getCurrentUser`, `weekStart` of
   * `memberProfiles.get`): MONDAY, SUNDAY or SATURDAY. `users.list` says MONDAY for everybody.
   */
  readonly weekStart: "MONDAY" | "SUNDAY" | "SATURDAY";
  /**
   * The workspace's first day of the week (`workspaceSettings.weekStart` of `workspaces.get`), which can differ from
   * the user's: MONDAY, SUNDAY or SATURDAY.
   */
  readonly workspaceWeekStart: "MONDAY" | "SUNDAY" | "SATURDAY";
  /**
   * The time zone of the process that runs the add-on (`TZ`): UTC, America/Los_Angeles, Europe/Belgrade or
   * Asia/Kolkata. It decides what `getHours()`, `getDay()` and `toLocaleDateString()` answer. The harness sets it
   * for the run and restores it. A worker thread cannot change its zone; there this is the zone the process has.
   * Run one `checkInvariants` at a time in a process.
   */
  readonly processTimeZone: string;
}

/** Where in a run a failure happened. `setup` and `settle` are the options of that name; `settled` is the check of the rules after them. */
export type InvariantPhase =
  "install" | "setup" | "step" | "settle" | "settled" | "upgrade" | "uninstall";

export interface InvariantFailure {
  readonly invariant: string;
  readonly phase: InvariantPhase;
  /** Replay with `seed` and `runs: 1`. */
  readonly seed: number;
  /**
   * The simplest world in which the same rule still fails with this seed: each part that the failure does not need
   * has its plainest value (the owner in UTC, ENTERPRISE, USD, weeks from Monday, a Wednesday noon, a process in UTC).
   * `message`, `step` and `trace` belong to the run in this world. The replay finds it again.
   */
  readonly setting: InvariantSetting;
  /** The parts of the world that the failure needs: with that part at its plainest value, the same rule held. */
  readonly needs: readonly (keyof InvariantSetting)[];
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
  /**
   * Each distinct request of the add-on that the twin refused with HTTP 501, across all runs. `ok` can be true with
   * refusals of an operation that got an answer another time: the rules then held, but they prove nothing about these
   * requests.
   */
  readonly refusals: readonly TwinRefusal[];
  /** How often each step ran, the author's and the default ones, across all runs. */
  readonly steps: Readonly<Record<string, number>>;
  /** How often a request or a delivery met each fault, across all runs. A fault with 0 never happened. */
  readonly faults: Readonly<Record<string, number>>;
  /** Each default step or fault that did not run, with the reason. */
  readonly leftOut: readonly { readonly name: string; readonly reason: string }[];
  /** How many records each rule of the suite compared, across all runs. */
  readonly compared: Readonly<Record<string, number>>;
  /** The rules that compared nothing, with the record that was missing. With one, `ok` is false. */
  readonly unproved: readonly { readonly invariant: string; readonly missing: string }[];
  /**
   * The operations of the add-on that the twin refused each time and never answered, so no rule saw what the add-on does
   * with an answer. A write with a reason in `untriedWrites` is not here. With one, `ok` is false.
   */
  readonly unanswered: readonly TwinRefusal[];
  /**
   * How often Clockify took each write that a handler declares, such as `jobs.close timeEntries.update`, and how many
   * requests each outside service got to which the add-on sends data, such as `outside.mail request`. When the jobs
   * send with `ctx.deliver`, these are their messages, and not a connection test or a read of the same service.
   */
  readonly writes: Readonly<Record<string, number>>;
  /**
   * The writes that no run made, without those that the suite names in `untriedWrites`. A write that the suite names and
   * a run made is here too. With one, `ok` is false.
   */
  readonly untried: readonly string[];
  /** Why the emulator refused a write that a handler tried and that no run made, for lack of a measured answer. */
  readonly refusedWrites: Readonly<Record<string, string>>;
  /**
   * What the plans from `minimalSubscriptionPlan` on do not all have, by operation of the add-on, and what no request of
   * a run was refused for. No rule saw what the add-on does there. An add-on that never sends such a request does not
   * meet the limit, so `ok` can be true.
   */
  readonly unreachedPlanLimits: readonly PlanLimit[];
}

/** Built-in rules, also reported by name. */
export const INVARIANT_UNINSTALL_INSTALLATION = "uninstall removes the installation";
export const INVARIANT_UNINSTALL_DATA = "uninstall removes the add-on's rows";
export const INVARIANT_UPGRADE_INSTALLATION = "upgrade keeps the installation";
export const INVARIANT_JOB_PROGRESS = "a handler asks for the progress of a job that exists";
export const INVARIANT_KEPT_FIELDS = "an update keeps the fields that it does not name";
export const INVARIANT_OWN_CHANGE =
  "a change of the add-on does not lead to the next one without end";
export const INVARIANT_REFUSED_MESSAGE =
  "a job goes on to its other messages when a service refuses one";
export const INVARIANT_PAGES = "every page answers";
export { INVARIANT_PERSON_EDIT, INVARIANT_REST } from "./everyday-faults";
export { INVARIANT_NAMES } from "./shown-ids";
export { INVARIANT_EVENTS_TAKEN } from "./refused-events";
/**
 * How often in a row an add-on can get the delivery of its own change and make the next change for it. An endless add-on comes to 16:
 * Clockify makes five attempts at a delivery, and each one adds three changes before a handler in the row fails.
 */
const CHANGES_IN_A_ROW = 12;
/** A delivery to the add-on. The delivery of a change that the add-on made while it handled another one follows that one. */
interface Row {
  /** How many changes of the add-on led to this delivery, plus one. */
  place: number;
  /** The highest place of the deliveries that followed. */
  last: number;
  readonly after?: Row;
}

/** The name a report gives to a run that ended with an error instead of a broken rule. */
const RUN_COMPLETES = "the run completes";
/** What a rule misses that never called `world.compared`. */
const NOTHING_SAID =
  'a word about it: call world.compared(records.length, "the record that the rule needs") in its check';
/** Its message: the error, and what was going on. The same error at another step is the same failure. */
const endedDuring = (error: string, what: string) => `${error} (during ${what})`;
const endedWith = ({ message }: InvariantFailure) =>
  message.slice(0, message.lastIndexOf(" (during "));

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
 * One of `values` for a seed. Each round of `values.length` consecutive seeds takes every value once, in an order
 * that changes from round to round and differs between the parts of the world, so the parts do not move in step.
 */
function inTurn<T>(values: readonly T[], seed: number, part: number): T {
  const at = seed >>> 0;
  const random = seededRandom((Math.floor(at / values.length) * 31 + part) ^ 0x776f726c);
  const order = values.map((_, index) => index);
  for (let last = order.length - 1; last > 0; last--) {
    const other = random.int(last + 1);
    [order[last], order[other]] = [order[other]!, order[last]!];
  }
  return values[order[at % values.length]!]!;
}

/** The defaults of a suite: which ones apply to the add-on, as often as their weight says, and why others do not. */
function chooseDefaults<
  T extends {
    readonly name: DefaultName;
    readonly applies: (facts: ReturnType<typeof declared>) => boolean | string;
  },
>(
  all: readonly T[],
  facts: ReturnType<typeof declared>,
  choices: CheckInvariantsOptions["defaults"] = {},
  leaveOut: (name: string, reason: string) => void,
): readonly T[] {
  return all.flatMap((item) => {
    const applies = item.applies(facts);
    if (applies !== true) {
      if (applies) leaveOut(item.name, applies);
      return [];
    }
    const choice = choices[item.name];
    if (choice && "leaveOut" in choice) {
      leaveOut(item.name, choice.leaveOut);
      return [];
    }
    return Array.from({ length: choice?.weight ?? 1 }, () => item);
  });
}

const faultName = ({ kind, operation, resource }: InvariantFault) =>
  [kind, operation ?? resource].filter(Boolean).join(" ");

/**
 * The world a seed chooses. Consecutive seeds take the installing user's zones in turn. The clock starts near the
 * Monday 00:00 UTC of a plain week, near a change of the zone's clocks, or near the Monday 00:00 UTC that ends the
 * week of such a change. The plans are those at or above `minimalPlan`. With `held`, the suite holds the zone.
 */
function setting(
  seed: number,
  minimalPlan: string,
  weekStarts: readonly InvariantSetting["weekStart"][],
  held?: string,
): InvariantSetting {
  // Its own random source, so the steps a seed chooses do not depend on the setting.
  const random = seededRandom(seed ^ 0x7a6f6e65);
  const timeZone = held ?? ZONES[(seed >>> 0) % ZONES.length]!;
  const anchors = [PLAIN_MONDAY];
  for (const change of clockChanges(timeZone)) {
    const day = Math.floor(change / DAY_MS);
    // 1970-01-01 was a Thursday: day 0 is three days after a Monday.
    anchors.push(change, (day - ((day + 3) % 7) + 7) * DAY_MS);
  }
  const start = random.pick(anchors)! + (random.int(2 * NEAR_MINUTES) - NEAR_MINUTES) * MINUTE_MS;
  const lowest = Math.max(0, PLANS.indexOf(minimalPlan));
  const plans = PLANS.slice(lowest);
  if (lowest <= PLANS.indexOf("PRO")) plans.push("TRIAL");
  return {
    timeZone,
    now: new Date(start).toISOString(),
    role: inTurn(ROLES, seed, 1),
    plan: inTurn(plans, seed, 2),
    currency: inTurn(CURRENCIES, seed, 3),
    weekStart: inTurn(weekStarts, seed, 4),
    processTimeZone: inTurn(PROCESS_ZONES, seed, 5),
    workspaceWeekStart: inTurn(WEEK_STARTS, seed, 6),
  };
}

/** The name the runtime gives a zone, or the process's own zone, so an alias compares equal. */
const zoneName = (timeZone?: string) =>
  new Intl.DateTimeFormat("en-GB", { timeZone }).resolvedOptions().timeZone;

/** Refuse a zone that the clock does not know, with words that say what to give. */
function checkZone(timeZone: string) {
  try {
    zoneName(timeZone);
  } catch (cause) {
    throw new TypeError(
      `Use an IANA timeZone such as Europe/Belgrade, not ${JSON.stringify(timeZone)}.`,
      { cause },
    );
  }
}

/**
 * Put the process in a time zone, where the runtime lets a running process change it: Node's main thread does, a
 * worker thread and other runtimes do not. Returns the zone the process then has and how to restore the earlier one.
 */
function enterZone(timeZone: string): { readonly timeZone: string; leave(): void } {
  const wanted = zoneName(timeZone);
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
    ?.env;
  const earlier = env?.TZ;
  if (env) env.TZ = timeZone;
  return {
    timeZone: zoneName() === wanted ? timeZone : zoneName(),
    leave() {
      if (!env) return;
      if (earlier === undefined) delete env.TZ;
      else env.TZ = earlier;
    },
  };
}

class Violation extends Error {}
/** The twin refused a request of the add-on in a default step. The run starts again without that step. */
class Refused extends Error {}
const AGAIN = Symbol("again");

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
  return redefineAddon(addon, { migrations });
}

/**
 * One trace line for each thing the twin had no recording for, so a 501 names its operation and the reason, and a rule
 * that waited for an event says why none came or that its body was made up.
 */
function unrecorded(clock: InvariantEmulator): string[] {
  const seen = new Set<string>();
  for (const { kind, action, method, path, refusal } of clock.requests ?? [])
    if (kind === "unknown")
      seen.add(
        `twin has no recording for ${action} (${method} ${path})` +
          (refusal ? `: ${refusal.reason}` : ""),
      );
  for (const gap of clock.unrecorded?.() ?? [])
    if (gap.kind === "delivery")
      seen.add(
        `twin has no recording for ${gap.event ?? "the events"} after ${gap.change}: ${gap.reason}`,
      );
  return [...seen];
}

/**
 * Run seeded property tests against the Clockify twin: install, random steps with injected faults, settle, remove.
 * Each run's seed also chooses the run's world: the installing user's role, time zone and week start, the plan, the
 * currency, where the twin's clock starts and the process's time zone; see {@link InvariantSetting}.
 * Each run checks every invariant after each step once the world has settled, and the built-in removal rules at the end.
 * Settling lets virtual time pass until the twin has made every webhook redelivery it scheduled, up to its last
 * attempt, as Clockify retries a delivery the add-on answered with 429, 5xx or an error. A rule with `immediate` is also
 * checked before that.
 * With `upgrade`, the first seed also gets a run that installs the earlier release, stores its data and upgrades before
 * the steps.
 * Each run also has steps, records and faults that the harness derives from the add-on: `defaults` tells them, and the
 * report counts them. Between them the outside services fail: in a run of a job, one message of `ctx.deliver` can be
 * refused with HTTP 422, get HTTP 503 or 429, or lose its answer. The trace names it, and before `settle` the services
 * recover. When a job had several messages for a service in one run, the seed comes once more with the first one
 * refused, and the job must still bring the others.
 * The first failure ends the runs. Its seed then runs again in simpler worlds, and the report gives the simplest one
 * that still fails.
 * A request of the add-on that the twin refuses with HTTP 501 is in `refusals`, and is written as a warning, also when
 * `transport` answers in place of the twin. When every rule held, one line on stdout says how many rules and runs.
 */
export async function checkInvariants(options: CheckInvariantsOptions): Promise<InvariantReport> {
  // The harness needs a database, to look at the tables after a removal too. SQLite in memory stands for the store that
  // forgets, and only the node runtime can have it.
  if (!options.database && options.addon.definition.store === "memory") {
    const addon = redefineAddon(options.addon, { runtime: "node", store: "sqlite" });
    options = { ...options, addon };
  }
  checkSuite(options);
  const emulate = await loadEmulator();
  const runs = options.runs ?? DEFAULT_RUNS;
  const length = options.length ?? DEFAULT_LENGTH;
  const first = options.seed ?? 1;
  const rate = options.faultRate ?? DEFAULT_FAULT_RATE;
  const open = options.database ?? memoryDatabase;
  const { manifest, pages: routes } = await options.addon.compile();
  const minimalPlan = manifest.minimalSubscriptionPlan;
  const weights = options.steps.map((step) => step.weight ?? 1);
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  if (!(totalWeight > 0)) throw new TypeError("Give at least one step a positive weight.");
  let checks = 0;
  const log = refusalLog();
  /** A run whose handler asked for a job that does not exist, and how to play it again. */
  interface Asked {
    readonly found: Omit<InvariantFailure, "message">;
    readonly drawn: InvariantSetting;
    readonly upgrade: InvariantUpgrade | undefined;
    readonly big: boolean;
  }
  let progress = progressReads<Asked>();
  /** The operations of the add-on that got an answer. */
  const answeredOperations = new Set<string>();
  /** The kinds of requests that have been looked up for it. */
  const answeredKinds = new Set<string>();
  const pages = [
    ...(manifest.components ?? []).map(({ path }) => path),
    ...(typeof manifest.settings === "string" ? [manifest.settings] : []),
  ];
  const projections = options.addon.definition.projections ?? [];
  const facts = declared(options.addon, manifest);
  const leftOut = new Map<string, string>();
  const leaveOut = (name: string, reason: string) => leftOut.set(name, reason);
  const showsIds = options.showsIds ?? {};
  checkShowsIds(showsIds, pages);
  for (const [path, reason] of Object.entries(showsIds)) leaveOut(`names on ${path}`, reason);
  /** A suite without steps only builds the emulator, as the check of a proposal does. */
  const plays = length > 0;
  // The emulator takes its own option after the world.
  const heldZone =
    typeof options.emulator === "object" && typeof options.emulator.timeZone === "string"
      ? options.emulator.timeZone
      : options.setting?.timeZone;
  if (heldZone !== undefined) checkZone(heldZone);
  const weekStarts = WEEK_STARTS.filter((day) => day !== "SUNDAY" || !usesApprovals(facts));
  const worldOf = (seed: number): InvariantSetting => ({
    ...setting(seed, minimalPlan, weekStarts, heldZone),
    ...options.setting,
  });
  const plans = plays ? await watchPlans(facts.operations, minimalPlan) : undefined;
  /** Whether a group of records is there. The reason of an author who leaves it out is in the report. */
  const has = (name: (typeof EVERYDAY_RECORDS)[number]) => {
    const choice = options.defaults?.[name];
    if (choice && "leaveOut" in choice) leaveOut(name, choice.leaveOut);
    return plays && !choice;
  };
  const ordinary = has("the ordinary records of a workspace");
  const bigToo = has("one big workspace");
  for (const { name, reason } of ordinary ? missingRecords(facts) : []) leaveOut(name, reason);
  const defaultSteps = chooseDefaults(EVERYDAY_STEPS, facts, options.defaults, leaveOut);
  const defaultFaults = chooseDefaults(EVERYDAY_FAULTS, facts, options.defaults, leaveOut);
  const serviceFaults = chooseDefaults(SERVICE_FAULTS, facts, options.defaults, leaveOut);
  const refusesFirst = chooseDefaults([FIRST_REFUSED], facts, options.defaults, leaveOut);
  const names = (items: readonly { readonly name: string }[]) =>
    Object.fromEntries(items.map(({ name }) => [name, 0]));
  /** What ran, for the report. The search for the simplest world counts nothing. */
  let counting = true;
  const stepCounts: Record<string, number> = {
    ...names(options.steps),
    ...(plays && names(defaultSteps)),
  };
  const faultCounts: Record<string, number> = {
    ...names((options.faults ?? []).map((fault) => ({ name: faultName(fault) }))),
    ...(plays && names([...defaultFaults, ...serviceFaults, ...refusesFirst])),
  };
  const count = (counts: Record<string, number>, name: string, by = 1) => {
    if (counting) counts[name] = (counts[name] ?? 0) + by;
  };
  const rules = [
    ...options.invariants,
    ...(options.settled ?? []),
    ...(options.removed ?? []),
    ...(options.upgrade?.invariants ?? []),
  ];
  const compared = names(rules);
  const missing = new Map<string, string>();
  /** The delivery that the add-on handles. */
  const handled = followed<Row | undefined>();
  /** The declared write that the add-on makes. */
  const writing = followed<string>();
  const refusedWrites = new Map<string, string>();
  /** The deliveries of a run by their text, because the add-on can store one and handle it later. */
  let rows = new Map<string, Row>();
  const textOf = (event: unknown, payload: unknown) =>
    `${String(event)} ${JSON.stringify(payload)}`;
  const { addon, declared: clockifyWrites } = await watchWrites(options.addon, {
    took: (write) => count(writeCounts, write),
    during: ({ event, payload }, call, write) =>
      handled.run(rows.get(textOf(event, payload)) ?? handled.getStore(), () =>
        writing.run(write, call),
      ),
  });
  const writes = [...clockifyWrites];
  // With a receiver of the suite's own, the world never sees the requests. A suite without a rule of its own, such as
  // the generated one of the projections, is not about messages.
  const elsewhere =
    options.env?.variables?.[OUTSIDE_LOCAL_ORIGIN] !== undefined || !options.invariants.length;
  /** The services that get data, by the name that `writes` of the report gives their requests. */
  const receivers = new Map(
    Object.entries((elsewhere ? undefined : options.addon.definition.outside) ?? {})
      .filter(([, { sends }]) => sends?.length)
      .map(([id]) => [id, `outside.${id} ${REQUEST}`]),
  );
  writes.push(...receivers.values());
  const writeCounts = names(writes.map((name) => ({ name })));
  // An add-on says what happens after a lost answer because a job sends with ctx.deliver. Then a connection test or a
  // read of the same service is no sign that the job sends.
  const byJobs = options.addon.definition.delivery !== undefined;
  /**
   * The writes with ctx.outside.fetch. They count when the jobs were seen to send, or the suite says why they do not,
   * because this can be another service.
   */
  const otherRequests = names([...receivers.values()].map((name) => ({ name })));
  const untriedWrites = options.untriedWrites ?? {};
  knownOptions("untriedWrites", untriedWrites, writes);
  watchUntried(untriedWrites);
  /** The default steps of the run that plays now in which the twin refused the add-on, by their number. */
  const refusedSlots = new Set<number>();

  /**
   * One run of a seed in one world, up to the first violation. `into` gets what the twin did not answer. With `refuse`,
   * it ends with that job's run.
   */
  const once = async (
    seed: number,
    drawn: InvariantSetting,
    upgrade: InvariantUpgrade | undefined,
    into: RefusalLog | undefined,
    /** The one run in a big workspace. It has a default step in place of the author's. */
    big: boolean,
    /** A message that the service refuses for good. */
    refuse?: FirstMessage & { readonly alone?: boolean },
  ): Promise<{ failure: InvariantFailure | typeof AGAIN | undefined; jobs: WatchedMessages }> => {
    let failure: InvariantFailure | typeof AGAIN | undefined;
    const random = seededRandom(seed);
    const trace: string[] = [];
    const errors: string[] = [];
    const events: AddonEvent[] = [];
    let app: AddonInstance | undefined;
    const inbound = { lose: 0, repeat: 0 };
    const { weekStart: _, workspaceWeekStart: __, processTimeZone, ...twin } = drawn;
    const chosen =
      typeof options.emulator === "function" ? options.emulator(seed, drawn) : options.emulator;
    knownOptions("emulator", chosen, EMULATOR_OPTIONS);
    const began = Date.parse(String(chosen?.now ?? drawn.now));
    const plan = String(chosen?.plan ?? drawn.plan);
    const currency = String(chosen?.currency ?? drawn.currency);
    const records = [
      ...(ordinary ? [ordinaryRecords(began, { plan, currency }, facts)] : []),
      ...(big ? [bigRecords(began, currency, facts)] : []),
    ];
    let trouble: Trouble | undefined;
    /** A default step runs, and what the twin refused in it. The report names it instead of the refusal log. */
    let inDefault = false;
    let refused: string | undefined;
    const refusal = () => refused;
    /** The default step that runs, and its fault. */
    let playing: readonly string[] = [];
    /** Whether the scheduled jobs run, and who wants to see their requests. */
    let onSchedule = false;
    let scheduledRuns = 0;
    let ofSchedule: Pick<Trouble, "scheduled" | "gave"> | undefined;
    const receive = (request: Request) =>
      app ? app.fetchHandler(request) : Promise.resolve(new Response(null, { status: 503 }));
    rows = new Map();
    /** What the add-on changed again and again, each time for its own change. */
    let endless: string | undefined;
    const clock = emulate({
      manifest,
      decisions: "model",
      ...twin,
      ...chosen,
      ...(records.length && { seed: joinSeeds(chosen?.seed, ...records) }),
      handler: async (request: Request) => {
        if (!app) return new Response(null, { status: 503 });
        time.event();
        const event = request.headers.get("clockify-webhook-event-type");
        if (!event) return app.fetchHandler(request);
        if (inbound.lose > 0) {
          inbound.lose--;
          count(faultCounts, "webhook-lost");
          trace.push(`lost delivery of ${event}`);
          return new Response(null, { status: 200 });
        }
        const body = await cloneOf(request).text();
        const payload = JSON.parse(body) as { readonly id?: string };
        // A handler gets the payload with the name of its event.
        const text = textOf(event, { ...payload, event });
        // Clockify sends a refused delivery again. What the add-on changes for it then follows on the changes before.
        const again = clock.events?.some(
          ({ status, dueAt, requestBody }) =>
            status === "RETRYING" && dueAt === undefined && requestBody === body,
        );
        const after = handled.getStore();
        const row: Row = (again && rows.get(text)) || {
          place: (after?.place ?? 0) + 1,
          last: 0,
          after,
        };
        rows.set(text, row);
        row.place = Math.max(row.place, row.last);
        for (let one: Row | undefined = row; one; one = one.after)
          one.last = Math.max(one.last, row.place);
        if (row.place > CHANGES_IN_A_ROW) {
          endless ??= `The add-on got ${event} for ${payload.id}, which it had changed itself, and changed something for it again, ${CHANGES_IN_A_ROW} times in a row. Clockify also reports what the add-on changes. Read the record first, and write only when it is not yet as the add-on wants it.`;
          return new Response(null, { status: 200 });
        }
        const take = (delivery: Request) => taken.watch(event, body, () => receive(delivery));
        return handled.run(row, async () => {
          if (inbound.repeat > 0) {
            inbound.repeat--;
            count(faultCounts, "webhook-repeat");
            trace.push(`repeated delivery of ${event}`);
            const again = new Request(cloneOf(request));
            again.headers.set("idempotency-key", crypto.randomUUID());
            await take(again);
          }
          return trouble?.deliver ? trouble.deliver(request, take) : take(request);
        });
      },
    });
    const taken = refusedEvents(clock);
    aimFaults(clock);
    /** What each record is called or was called. Clockify's delete takes the record out of the state, and its name too. */
    const named = knownNames(clock.state);
    const { asUser } = clock;
    clock.asUser = (...given) => {
      const person = asUser(...given);
      return { ...person, fetch: named.watch(person.fetch) };
    };
    // Before the lines that count a dropped fault: one that waits for the end of a rule is not dropped.
    const withoutFaults = holdFaults(clock);
    const follow = explainTimeouts(clock);
    onlyDeclaredRoutes(clock, routes, () => app);
    // Watch at the twin itself, so that a transport that calls the twin past `next` hides no refusal of the add-on. In a
    // default step the report names the refusal, and the log does not.
    if (into) Object.assign(clock, { fetch: into.watch(clock.fetch, () => inDefault) });
    /** The faults of the suite that were queued, less those that were dropped before a request met them. */
    const injected: { readonly name: string; readonly remaining: number }[] = [];
    const drop = clock.clearFaults?.bind(clock);
    if (drop)
      clock.clearFaults = (match = () => true) =>
        drop((fault) => {
          const dropped = match(fault);
          if (dropped)
            injected.push({ name: faultName(fault), remaining: -(fault.remaining ?? 0) });
          return dropped;
        });
    const dropAll = clock.clearFaults;
    // After the line that takes the twin's fetch, so that it sees the add-on in the default steps too.
    const watched = watchTwin(clock);
    const updates = watchUpdates(clock);
    const reasons = emulatorRefusals(clock);
    // The add-on and the twin share one clock. A wait moves it at once, and a restart may shift the add-on's.
    const time = await virtualTime(clock);
    const reach = letPeopleWait(clock, time);
    // The latest settings, whoever saves them.
    const sendLifecycle = clock.sendLifecycle.bind(clock) as (
      type: string,
      data?: object,
    ) => Promise<Response>;
    clock.sendLifecycle = (type: string, data?: object) => {
      settingsOf(data, people.settings);
      return sendLifecycle(type, data);
    };
    joinWorkspace(clock.state.users as Record<string, unknown>[], clock.workspaceId);
    const { settings: ownSettings, seed: ownSeed } = (chosen ?? {}) as {
      readonly settings?: { readonly weekStart?: InvariantSetting["weekStart"] };
      readonly seed?: {
        readonly users?: readonly { id: string; settings?: typeof ownSettings }[];
        readonly memberProfiles?: readonly ({ id: string } & NonNullable<typeof ownSettings>)[];
      };
    };
    const isInstaller = ({ id }: { readonly id: string }) => id === clock.userId;
    const seededStart =
      ownSeed?.memberProfiles?.find(isInstaller)?.weekStart ??
      ownSeed?.users?.find(isInstaller)?.settings?.weekStart;
    const weekStart = options.setting?.weekStart ?? seededStart ?? drawn.weekStart;
    const workspaceWeekStart =
      options.setting?.workspaceWeekStart ?? ownSettings?.weekStart ?? drawn.workspaceWeekStart;
    // As on Clockify, a person's own is in the member profile and in GET /user,
    // and the list of people says MONDAY for everybody.
    const startWeekOn = (day: InvariantSetting["weekStart"]) => {
      const profiles = clock.state.memberProfiles as { id: string; weekStart?: string }[];
      const own = profiles.find(isInstaller);
      if (own) own.weekStart = day;
      else profiles.push({ id: clock.userId, weekStart: day });
    };
    startWeekOn(weekStart);
    (clock.settings as { weekStart: string }).weekStart = workspaceWeekStart;
    // What the twin and the process hold, which is the world above unless the caller's emulator options replaced it.
    const environment = clock.environment();
    const zone = enterZone(processTimeZone);
    const heldBySuite = (part: "timeZone" | "weekStart") =>
      options.setting?.[part] !== undefined ||
      (part === "weekStart" ? seededStart !== undefined : Object.hasOwn(chosen ?? {}, part));
    const held: { -readonly [Part in keyof InvariantSetting]: InvariantSetting[Part] } = {
      timeZone: environment.timeZone ?? drawn.timeZone,
      now: new Date(clock.now()).toISOString(),
      role: environment.role as InvariantSetting["role"],
      plan: environment.plan,
      currency:
        environment.currencies.find((currency) => currency.isDefault)?.code ?? drawn.currency,
      weekStart,
      workspaceWeekStart,
      processTimeZone: zone.timeZone,
    };
    // A default step can move the installing user, and a replay needs the world of the start.
    const startSetting: InvariantSetting = { ...held };
    const services = failingServices(
      serviceFaults,
      // Its own random sources, so the steps a seed chooses do not depend on the messages.
      (run) => seededRandom((seed * 1_009 + run) ^ 0x6f757473),
      rate,
      (name, line) => {
        trace.push(line);
        count(faultCounts, name);
      },
      {
        change(random, about) {
          jobs.changes();
          return people.change(random, about);
        },
        decide(random) {
          jobs.changes();
          return people.decide(random);
        },
      },
    );
    const jobs = watchMessages(addon, services.answer, refuse);
    // What stays open is opened last, so that a wrong option above leaves nothing behind.
    const openRest = async () => {
      const storage = await open();
      try {
        const { outside, variables } = options.addon.definition;
        return { storage, receiver: await outsideReceiver(outside, variables) };
      } catch (error) {
        await storage.close?.();
        throw error;
      }
    };
    const { storage, receiver } = await openRest().catch(async (error: unknown) => {
      await clock.close();
      time.close();
      zone.leave();
      throw error;
    });
    const outside = jobs.attach(receiver);
    /** Whether each database call and each request of the add-on takes a millisecond. */
    let slow = false;
    const takesTime = () => (slow ? time.sleep(1) : undefined);
    const db = databaseOn(time, storage.db, (statements) => {
      for (const { sql, params } of onSchedule ? statements : [])
        if (!/^\s*SELECT\b/i.test(sql)) ofSchedule?.gave?.(params.join("\n"), scheduledRuns);
      return takesTime();
    });
    let later = 0;
    // Set while the harness itself opens the pages: neither a fault nor the suite's transport stands in between.
    let direct = false;
    const now = options.env?.now ?? (() => time.addonNow() + later);
    const transport = options.transport && (into?.standIns(options.transport) ?? options.transport);
    const answered = async (request: Request) => {
      const { method, url } = request;
      const response = await (transport && !direct
        ? transport(request, reach, world)
        : reach(request));
      const { pathname } = new URL(url);
      const kind = `${method} ${pathname.replace(/[0-9a-f]{24}/g, "{id}")}`;
      if (!isRefusal(response) && !response.headers.has(FAULT_HEADER) && !answeredKinds.has(kind)) {
        answeredKinds.add(kind);
        const operation = await operationAt(method, pathname);
        if (operation) answeredOperations.add(operation.name);
      }
      return response;
    };
    const outbound: typeof globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      await takesTime();
      const scheduled = onSchedule ? ofSchedule?.scheduled : undefined;
      const read = scheduled && cloneOf(request);
      const sent = plans && cloneOf(request);
      if (request.method === "DELETE") named.note();
      const response = await follow(request, () =>
        trouble?.request ? trouble.request(request, answered) : answered(request),
      );
      if (read) await scheduled(read, scheduledRuns);
      if (sent) await plans.see(sent, response, { plan, state: clock.state });
      const reason = await reasons.read(response);
      if (reason) trace.push(reason);
      if (isRefusal(response)) {
        const why = `the ${await reasonOf(response)}`;
        const write = writing.getStore();
        if (write) refusedWrites.set(write, why);
        if (inDefault) refused ??= why;
      }
      return response;
    };
    const observe = options.env?.observe;
    const start = (addon: CompiledAddon) =>
      watched(addon).instantiate({
        ...options.env,
        variables: { ...outside.variables, ...options.env?.variables },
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
        onError: withOwnErrors((error, context) => {
          taken.reported(error);
          errors.push(reasons.explain(`${context.source}: ${reportedText(error)}`));
          passError(options.env?.onError, error, context, reasons.explain);
        }),
      });
    const identity = { workspaceId: clock.workspaceId, addonId: clock.addonId };
    const userOf = (userId: string) =>
      (clock.state.users as Record<string, unknown>[]).find(({ id }) => id === userId);
    /** The plans FREE and BASIC have no approvals and no lock date. */
    const hasApprovalsAndLock = () => !["FREE", "BASIC"].includes(clock.environment().plan);
    const world: InvariantWorld = {
      get app() {
        if (!app) throw new Error("The add-on is not running.");
        return app;
      },
      clock,
      db,
      outside,
      ...identity,
      random,
      seed,
      setting: held,
      now,
      errors,
      events,
      note: (line) => trace.push(line),
      userFetch(userId = clock.userId) {
        const user = userOf(userId);
        if (user && !isPresent(user))
          throw new TypeError(
            `${String(user.name)} (${userId}) has left the workspace and sends no request. Choose from world.people().`,
          );
        return answeredOnly(
          clock.asUser(userId, { settings: clock.settings, scope: clock.scope }).fetch,
          (path) => {
            const made = path.split("/").find((part) => people.owns(part));
            return made
              ? ` The harness made ${made}. Choose a record of your own: world.everyday(id) is false for it.`
              : "";
          },
        );
      },
      people() {
        const timers = new Set(
          clock.state.entries
            .filter(({ timeInterval }) => !timeInterval.end)
            .map(({ userId }) => userId),
        );
        return (clock.state.users as Record<string, unknown>[])
          .filter((user) => isPresent(user) && !timers.has(String(user.id)))
          .map(({ id }) => String(id));
      },
      addPerson(person) {
        knownOptions("world.addPerson", person, ["name", "role", "manages", "left"]);
        return addPerson(clock, person);
      },
      async approve(userId, at) {
        if (!userOf(userId))
          throw new TypeError(
            `world.approve: no person of this workspace has the ID ${JSON.stringify(userId)}.`,
          );
        if (!hasApprovalsAndLock()) return false;
        const { act } = clock as unknown as {
          act(change: string, input: object): Promise<{ record: unknown }>;
        };
        try {
          const start = new Date(at).toISOString();
          const { record } = await act("approvals.submit", { userId, start });
          const { id } = record as { id: string };
          await act("approvals.updateStatus", { approvalRequestId: id, state: "APPROVED" });
          return true;
        } catch (error) {
          if (!(error instanceof TypeError)) throw error;
          trace.push(`world.approve approved nothing: ${error.message}`);
          return false;
        }
      },
      lock(until) {
        if (!hasApprovalsAndLock()) return false;
        (clock.settings as { lockTimeEntries: string | null }).lockTimeEntries =
          until === undefined ? null : new Date(until).toISOString();
        return true;
      },
      everyday: (recordId) => people.owns(recordId),
      async runSchedules() {
        await clock.advance(HOUR_MS);
        time.event();
        onSchedule = true;
        scheduledRuns++;
        const sent = outside.calls.length;
        const outcomes = await world.app.runSchedules();
        const ended = [];
        for (const outcome of outcomes)
          ended.push({
            job: outcome.job,
            status:
              outcome.status === "started" ? (await outcome.completion).status : outcome.status,
          });
        onSchedule = false;
        for (const { body } of outside.calls.slice(sent)) ofSchedule?.gave?.(body, scheduledRuns);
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
        // Without this, the action of nobody would run as the installing user, with the rights of an admin.
        for (const [key, value] of Object.entries(as ?? {}))
          if (value === undefined)
            throw new TypeError(
              `world.action got no ${key} to act as. world.random.pick(world.people()) gives nobody when everybody ` +
                "has a running timer. Then return from the step.",
            );
        return clock.sendFromComponent(path, {
          method: "POST",
          body: body ?? {},
          ...as,
        });
      },
      open: (link, form) =>
        openLink((request) => world.app.fetchHandler(request), manifest.baseUrl, link, form),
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
        app = await start(jobs.addon);
      },
      finished: (subjectId) => finishedJob(world.app, time, identity, subjectId),
      compared(records, what) {
        if (!Number.isSafeInteger(records) || records < 0)
          throw new TypeError("Give world.compared the number of records, a whole number from 0.");
        if (!checking) throw new TypeError("Call world.compared in the check of a rule.");
        count(compared, checking, records);
        if (!missing.has(checking)) missing.set(checking, what);
      },
    };
    const people = new People(world, seededRandom(seed ^ 0x65766572), facts);
    const everyday: Everyday = Object.assign(people, {
      time,
      async down(work: () => Promise<void>) {
        const previous = world.app;
        app = undefined;
        await previous.shutdown();
        try {
          await work();
        } finally {
          app = await start(jobs.addon);
        }
      },
      live(timeZone: string, first: InvariantSetting["weekStart"]) {
        // What the suite holds stays as it is.
        if (!heldBySuite("timeZone")) {
          (clock as unknown as { configure(patch: object): void }).configure({ timeZone });
          held.timeZone = timeZone;
        }
        if (!heldBySuite("weekStart")) {
          startWeekOn(first);
          held.weekStart = first;
        }
      },
    });

    /** The rule that runs, for `world.compared`. */
    let checking: string | undefined;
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
      failure = {
        invariant,
        phase,
        seed,
        setting: startSetting,
        needs: [],
        step,
        message,
        trace: failureTrace(),
      };
      throw new Violation(message);
    };
    /** End the run when the job whose message was refused has ended, because nothing later is to be shown. */
    const endWithRefused = (phase: InvariantPhase) => {
      if (!jobs.over) return;
      const undone = jobs.leftUndone();
      if (undone) fail(INVARIANT_REFUSED_MESSAGE, phase, undone);
      throw new Violation("The job went on.");
    };
    const verify = async (rules: readonly AddonInvariant[], phase: InvariantPhase) => {
      endWithRefused(phase);
      for (const rule of rules) {
        checks++;
        let outcome: unknown;
        checking = rule.name;
        try {
          outcome = await withoutFaults(async () => rule.check(world));
        } catch (error) {
          fail(rule.name, phase, text(error));
        } finally {
          checking = undefined;
        }
        if (outcome === false) fail(rule.name, phase, `${rule.name} does not hold.`);
        if (typeof outcome === "string" && outcome) fail(rule.name, phase, outcome);
      }
    };
    /** Whether rules hold now, without a word in the report. */
    const holds = async (rules: readonly AddonInvariant[]) => {
      const before = counting;
      counting = false;
      try {
        for (const rule of rules) {
          checking = rule.name;
          const outcome = await withoutFaults(async () => rule.check(world));
          if (outcome === false || (typeof outcome === "string" && outcome)) return false;
        }
        return true;
      } catch {
        return false;
      } finally {
        checking = undefined;
        counting = before;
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
      const before = doing;
      doing = { ...before, what: `the wait for Clockify's redeliveries after ${before.what}` };
      await people.changed();
      for (let round = 0; round < MAX_REDELIVERY_ROUNDS; round++) {
        let due: number | undefined;
        for (const event of clock.events ?? [])
          if (
            event.dueAt !== undefined &&
            (event.status === "PENDING" || event.status === "RETRYING") &&
            (due === undefined || event.dueAt < due)
          )
            due = event.dueAt;
        if (due === undefined) {
          doing = before;
          return describeDeliveries();
        }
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
    const delivered = (options.settled ?? []).filter((rule) => rule.delivered);
    /**
     * Check the rules that opted in now, then let Clockify redeliver and check every rule. An update that reset a field
     * and a row of changes without end come before the other rules, because one of them can fail for it.
     */
    const settled = async (rules: readonly AddonInvariant[], phase: InvariantPhase) => {
      named.note();
      await verify(immediate, phase);
      await redeliver();
      if (updates.lost.length) fail(INVARIANT_KEPT_FIELDS, phase, updates.lost.join("\n"));
      if (endless) fail(INVARIANT_OWN_CHANGE, phase, endless);
      const notTaken = taken.message();
      if (notTaken) fail(INVARIANT_EVENTS_TAKEN, phase, notTaken);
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
    /** Drop the suite's faults of deliveries that no delivery has met yet. */
    const dropDeliveryFaults = () => {
      const queued = inbound.lose + inbound.repeat;
      if (queued) trace.push(`quiet: ${queued} queued webhook fault(s) dropped`);
      inbound.lose = 0;
      inbound.repeat = 0;
    };
    /** Each projection that the add-on declares gets its rule, with no rule or settle of the add-on's own. */
    const checkProjections = async (phase: InvariantPhase) => {
      if (!projections.length) return;
      doing = { phase, what: "the check of the projections" };
      // The check drops the faults that the twin still holds. The ones of deliveries wait here.
      dropDeliveryFaults();
      await builtIn(INVARIANT_PROJECTION, phase, () => reconcileProjections(world, projections));
      for (const projection of projections)
        await builtIn(INVARIANT_PROJECTION, phase, () => projectionDifference(world, projection));
    };
    /** Run the scheduled jobs until each of them succeeds. */
    const runJobs = async () => {
      for (let run = 0; run < REPAIR_RUNS; run++) {
        const outcomes = await world.runSchedules();
        if (outcomes.every(({ status }) => status === "succeeded")) break;
      }
    };
    /** After a default step: the faults are over, and the add-on repairs what it can in its own ways. */
    const repair = async () => {
      services.recover();
      // The suite says how its work ends, for example with the scheduled jobs.
      if (options.settle) await options.settle(world);
      else if (facts.scheduled) await runJobs();
      await checkProjections("step");
    };
    /** One default step, every second time with a default fault. */
    const everydayStep = async (slot: number) => {
      if (refusedSlots.has(slot)) return;
      inDefault = true;
      refused = undefined;
      try {
        await playEveryday(slot);
        // After an error it stays true: a delivery that is still under way belongs to this step.
        inDefault = false;
      } catch (error) {
        // The refusal is the cause of whatever the add-on, a rule or the suite's settle did after it.
        const reason = refusal();
        if (!reason) throw error;
        refusedSlots.add(slot);
        for (const name of playing) leaveOut(name, reason);
        throw new Refused();
      } finally {
        services.failAgain();
      }
    };
    const playEveryday = async (slot: number) => {
      const fault =
        big || slot % 2
          ? inTurn(
              big
                ? defaultFaults.filter(({ name }) => name === "a record goes while a list is read")
                : defaultFaults,
              slot >> 1,
              7,
            )
          : undefined;
      const fitting = defaultSteps.filter((item) => {
        if (big) return item.entry;
        if (!fault) return true;
        if (!fault.entry) return !item.time;
        return item.entry && (fault.again === undefined || fault.again === Boolean(item.again));
      });
      const item = fitting.length ? inTurn(fitting, slot >> 1, 8) : undefined;
      if (!item && !(fault && facts.scheduled)) return;
      playing = [item, fault].flatMap((part) => (part ? [part.name] : []));
      const title = `${item?.name ?? "the jobs run"}${fault ? `, while ${fault.name}` : ""}`;
      doing = { phase: "step", what: `the default step: ${title}` };
      trace.push(doing.what);
      const untested = () => {
        if (refused) throw new Refused();
      };
      const byDeliveries = Boolean(item?.entry && !fault?.jobRepairs && delivered.length);
      if (byDeliveries) {
        // A delivery that gets lost is a default fault of its own. One of the suite, before this step or in it, would
        // blame a rule that only the deliveries keep.
        dropDeliveryFaults();
        if (!(await holds(delivered))) await repair();
      }
      let crashed: () => void;
      const crash = new Promise<void>((resolve) => (crashed = resolve));
      people.begin();
      trouble = fault?.start({
        people,
        time,
        hit: () => count(faultCounts, fault.name),
        crash: () => crashed(),
        onSchedule: () => onSchedule,
        async slowly(work) {
          slow = true;
          try {
            return await work();
          } finally {
            slow = false;
          }
        },
      });
      const work = (async () => {
        try {
          // Whether a fault matters can depend on the entry, so more than one meets it.
          for (let times = fault?.entry ? ENTRIES_IN_FAULT : 1; item && times > 0; times--) {
            await item.run(everyday);
            count(stepCounts, item.name);
          }
        } catch (error) {
          if (!(error instanceof NotPossible)) throw error;
          trace.push(`left out: ${error.message}`);
          if (counting) leftOut.set(item!.name, error.message);
        }
        if (fault && facts.scheduled && !byDeliveries) await world.runSchedules();
      })();
      work.catch(() => undefined);
      const verdict = trouble?.verdict;
      ofSchedule = trouble;
      if (trouble) {
        const over = await Promise.race([work.then(() => "done"), crash.then(() => "crash")]);
        const { end } = trouble;
        trouble = undefined;
        if (over === "crash") await world.restart({ crash: true });
        await end?.();
      } else await work;
      untested();
      await redeliver();
      untested();
      const repaired = item?.time || fault?.jobRepairs;
      if (repaired) await repair();
      ofSchedule = undefined;
      untested();
      checks += verdict ? 1 : 0;
      const broken = verdict?.();
      if (broken) fail(broken.rule, "step", broken.message);
      await settled(
        [
          ...options.invariants,
          ...(repaired ? (options.settled ?? []) : byDeliveries ? delivered : []),
        ],
        "step",
      );
    };
    /** What each page answered in the last look, without those that show IDs for a reason. */
    const opened = new Map<string, string>();
    /**
     * Open every page of the add-on as the person who installed it. Only an answer that the twin refused is no bug. A
     * page that shows the progress of a job asks for it here at the latest.
     */
    const openPages = async () => {
      doing = { phase: "settled", what: "a last look at each page" };
      clock.clearFaults?.(() => true);
      direct = true;
      for (const path of pages) {
        const refused = () =>
          (clock.requests ?? []).filter(({ kind }) => kind === "unknown").length;
        const before = refused();
        const response = await clock.sendComponent(path);
        const { status } = response;
        if (status >= 500 && refused() === before)
          return `The page ${path} answered ${status} to ${startSetting.role === "owner" ? "the owner" : "an admin"}.`;
        if (!(path in showsIds)) opened.set(path, await response.text());
      }
      direct = false;
      return undefined;
    };
    const expect = async (response: Promise<Response>, what: string) => {
      const { status } = await response;
      if (status >= 300) throw new Error(`${what} returned ${status}.`);
    };

    /** Install the add-on, and wait for the job that its installation starts. */
    const install = async () => {
      await expect(clock.sendLifecycle("INSTALLED"), "INSTALLED");
      const { onInstalled } = options.addon.definition;
      if (typeof onInstalled === "object" && onInstalled.start)
        await world.finished(onInstalled.start);
    };

    const prepare = async () => {
      if (!options.setup) return;
      const before = doing;
      doing = { phase: "setup", what: "setup" };
      await options.setup(world);
      doing = before;
    };

    const play = async () => {
      if (upgrade) {
        app = await start(earlier(jobs.addon, upgrade.from));
        trace.push(`install release with migrations up to ${upgrade.from}`);
        await install();
        doing = { phase: "upgrade", what: "upgrade.before" };
        await upgrade.before?.(world);
        doing = { phase: "upgrade", what: "the upgrade" };
        await app.shutdown();
        app = await start(jobs.addon);
        trace.push("upgrade");
        await prepare();
        await builtIn(INVARIANT_UPGRADE_INSTALLATION, "upgrade", async () =>
          (await world.app.stores.installations.load(clock.workspaceId, clock.addonId))
            ? undefined
            : "The upgraded add-on lost the installation.",
        );
        await settled([...(upgrade.invariants ?? []), ...options.invariants], "upgrade");
      } else {
        app = await start(jobs.addon);
        trace.push(big ? "install in a big workspace" : "install");
        await install();
        await prepare();
        await settled(options.invariants, "install");
      }
      if (big) await everydayStep(seed);
      const alone = Math.floor(length / 2);
      for (let index = 0; index < (big ? 0 : length); index++) {
        step = undefined;
        doing = { phase: "step", what: `the wait before step ${index}` };
        await clock.advance(STEP_MS);
        if (options.faults?.length && random.chance(rate)) {
          const fault = random.pick(options.faults)!;
          const remaining = fault.remaining ?? 1;
          if (fault.kind === "webhook-lost") inbound.lose += remaining;
          else if (fault.kind === "webhook-repeat") inbound.repeat += remaining;
          else {
            clock.inject({ remaining, ...fault });
            injected.push({ name: faultName(fault), remaining });
          }
          trace.push(`fault ${JSON.stringify({ remaining, ...fault })}`);
        }
        let roll = random.next() * totalWeight;
        const picked = weights.findIndex((weight) => (roll -= weight) < 0);
        const chosen = options.steps[picked < 0 ? options.steps.length - 1 : picked]!;
        step = index;
        doing = { phase: "step", what: `step ${step}: ${chosen.name}` };
        trace.push(doing.what);
        await chosen.run(world);
        count(stepCounts, chosen.name);
        await settled(options.invariants, "step");
        step = undefined;
        const until = (steps: number) =>
          Math.floor((Math.max(0, steps - alone) * DEFAULT_STEPS) / (length - alone));
        for (let turn = until(index); turn < until(index + 1); turn++)
          await everydayStep((seed >>> 0) * DEFAULT_STEPS + turn);
      }
      step = undefined;
      services.recover();
      doing = { phase: "settled", what: "the end of the steps" };
      // The default step of the big workspace has just done the same.
      if (!big) {
        if (options.settle) {
          await clock.advance(STEP_MS);
          doing = { phase: "settle", what: "settle" };
          trace.push("settle");
          await options.settle(world);
        } else if (
          facts.scheduled &&
          (await holds([...options.invariants, ...delivered])) &&
          !(await holds(options.settled ?? []))
        ) {
          // Only a job can still do the work that a settled rule waits for. A suite whose rules hold counts no more runs.
          trace.push("the scheduled jobs run before the settled rules");
          await runJobs();
        }
        // The settled rules read a table that is right, or the failure names the table.
        await checkProjections("settled");
        await settled([...options.invariants, ...(options.settled ?? [])], "settled");
      }
      if (plays) {
        await builtIn(INVARIANT_PAGES, "settled", openPages);
        await builtIn(INVARIANT_NAMES, "settled", async () =>
          pageWithIds(opened, clock.state, named.gone()),
        );
      }
      progress.add(events, {
        found: {
          invariant: INVARIANT_JOB_PROGRESS,
          phase: "settled",
          seed,
          setting: startSetting,
          needs: [],
          trace: failureTrace(),
        },
        drawn,
        upgrade,
        big,
      });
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
      await time.run(() =>
        play().catch((error: unknown) => {
          // A step can complain about the refused message itself.
          endWithRefused(doing.phase);
          throw error;
        }),
      );
    } catch (error) {
      if (error instanceof Refused) failure = AGAIN;
      else if (!(error instanceof Violation)) {
        const message = reasons.explain(text(error));
        failure = {
          invariant: RUN_COMPLETES,
          phase: doing.phase,
          seed,
          setting: startSetting,
          needs: [],
          step,
          message: endedDuring(message, doing.what),
          trace: failureTrace(`error during ${doing.what}: ${message}`),
        };
      }
    } finally {
      // The queue still holds what no request met.
      dropAll?.(() => true);
      const met = new Map<string, number>();
      for (const { name, remaining } of injected) met.set(name, (met.get(name) ?? 0) + remaining);
      for (const [name, times] of met)
        if (Object.hasOwn(faultCounts, name)) count(faultCounts, name, Math.max(0, times));
      await time.run(async () => app?.shutdown());
      await clock.close();
      time.close();
      // The add-on takes such an error for a lost answer, so a rule that failed can only be its result.
      const [thrown] = outside.errors.splice(0);
      if (thrown !== undefined && failure !== AGAIN) {
        const message = `world.outside.answer threw: ${text(thrown)}`;
        failure = {
          invariant: RUN_COMPLETES,
          phase: doing.phase,
          seed,
          setting: startSetting,
          needs: [],
          step,
          message: endedDuring(message, doing.what),
          trace: failureTrace(message),
        };
      }
      for (const service of byJobs ? jobs.arrived : outside.calls.map((call) => call.service)) {
        const request = receivers.get(service ?? "");
        if (request) count(writeCounts, request);
      }
      for (const { service, method } of byJobs ? outside.calls : []) {
        const request = receivers.get(service ?? "");
        if (request && method !== "GET" && method !== "HEAD") count(otherRequests, request);
      }
      await outside.close();
      await storage.close?.();
      zone.leave();
    }
    return { failure, jobs };
  };

  /**
   * A run, and again without each default step in which the twin refused the add-on. Only the seed decides which steps
   * these are, so a replay of the seed alone plays the same.
   */
  const attempt = async (...given: Parameters<typeof once>) => {
    refusedSlots.clear();
    for (;;) {
      const counts = [stepCounts, faultCounts, compared, writeCounts, otherRequests];
      const before = { checks, counts: counts.map((times) => ({ ...times })) };
      const { failure, jobs } = await once(...given);
      if (failure !== AGAIN) return { failure, jobs };
      checks = before.checks;
      for (const [index, times] of counts.entries()) Object.assign(times, before.counts[index]);
    }
  };

  /** Each job and service that had a message, and whether the job was seen to go on after a refused one. */
  const senders = new Map<string, { several: boolean; wentOn: boolean }>();
  /**
   * One seed in one world. When a job had several messages for a service, the seed comes once more with the first one
   * refused. Each seed does: a job can go on in one world and stop in another, such as on another day of the week.
   * Returns the first violation.
   */
  const violation = async (
    ...given: Parameters<typeof once>
  ): Promise<InvariantFailure | undefined> => {
    const { failure, jobs } = await attempt(...given);
    if (failure) return failure;
    const [seed, drawn, upgrade, , big] = given;
    for (const { job, service, several, first } of jobs.senders()) {
      const sender = senders.get(`${job} ${service}`) ?? { several, wentOn: false };
      senders.set(`${job} ${service}`, sender);
      sender.several ||= several;
      if (!first || !refusesFirst.length) continue;
      const before = counting;
      counting = false;
      let again = await attempt(seed, drawn, upgrade, undefined, big, first);
      // Which run takes a message is a matter of a moment, so the runs beside it let it go first now.
      if (!again.failure && again.jobs.unclear)
        again = await attempt(seed, drawn, upgrade, undefined, big, { ...first, alone: true });
      counting = before;
      if (again.failure) return again.failure;
      if (!again.jobs.judged || again.jobs.unclear) continue;
      sender.wentOn = true;
      checks++;
      count(faultCounts, FIRST_REFUSED.name);
    }
    return undefined;
  };

  /** The first handler that asked for a job that does not exist, in the runs so far. */
  const lostProgress = () =>
    progress
      .results()
      .flatMap(({ run, message }) =>
        message ? [{ ...run, found: { ...run.found, message } }] : [],
      )
      .at(0);

  /** The same seed in simpler worlds: all parts plain at once, then each part by itself. */
  const simplest = async (
    found: InvariantFailure,
    drawn: InvariantSetting,
    upgrade: InvariantUpgrade | undefined,
    big: boolean,
  ): Promise<InvariantFailure> => {
    counting = false;
    const parts = (Object.keys(PLAINEST) as (keyof InvariantSetting)[]).filter(
      (part) => options.setting?.[part] === undefined && drawn[part] !== PLAINEST[part],
    );
    const passes = checks;
    const again = async (world: InvariantSetting) => {
      progress = progressReads();
      const failure =
        (await violation(found.seed, world, upgrade, undefined, big)) ?? lostProgress()?.found;
      return failure?.invariant === found.invariant &&
        // Another error in a simpler world is another failure.
        (found.invariant !== RUN_COMPLETES || endedWith(failure) === endedWith(found))
        ? failure
        : undefined;
    };
    const plain = (some: readonly (keyof InvariantSetting)[]) =>
      Object.fromEntries(some.map((part) => [part, PLAINEST[part]]));
    let failure = found;
    let world = drawn;
    const needs: (keyof InvariantSetting)[] = [];
    const all = parts.length ? await again({ ...drawn, ...plain(parts) }) : undefined;
    if (all) failure = all;
    else if (parts.length === 1) needs.push(...parts);
    else
      for (const part of parts) {
        const simpler = { ...world, ...plain([part]) };
        const still = await again(simpler);
        if (still) [failure, world] = [still, simpler];
        else needs.push(part);
      }
    checks = passes;
    return { ...failure, needs };
  };

  const report = (failures: readonly InvariantFailure[]): InvariantReport => {
    const requests = Object.entries(otherRequests);
    const sent = requests.some(([request]) => writeCounts[request]);
    const explained = (request: string) => Object.hasOwn(untriedWrites, request);
    // A reason can also say why no job sends. The request of its own service does not make that reason wrong.
    if (sent || requests.some(([request]) => explained(request)))
      for (const [request, times] of requests)
        if (sent || !explained(request)) writeCounts[request] ||= times;
    for (const [name, times] of Object.entries({ ...stepCounts, ...faultCounts }))
      if (times) leftOut.delete(name);
    for (const { name } of plays ? defaultSteps : [])
      if (!stepCounts[name] && !leftOut.has(name))
        leaveOut(name, "the runs were too few to reach it");
    for (const { name, misses } of plays ? defaultFaults : []) {
      const reason = misses?.(facts);
      if (reason && !faultCounts[name] && !leftOut.has(name)) leaveOut(name, reason);
    }
    for (const [write, reason] of Object.entries(untriedWrites))
      if (!writeCounts[write]) leaveOut(write, reason);
    // A run that failed ended early, so only a complete check says what no run had.
    const unproved = failures.length
      ? []
      : rules
          .filter(({ name }) => !compared[name])
          .map(({ name }) => ({ invariant: name, missing: missing.get(name) ?? NOTHING_SAID }));
    // A write that no run made needs its reason, and a reason needs a write that no run made.
    const untried = failures.length
      ? []
      : writes.filter(
          (write) => Boolean(writeCounts[write]) === Object.hasOwn(untriedWrites, write),
        );
    // Whoever says why no run makes a write has seen that the twin has no answer to it.
    const excused = new Set(Object.keys(untriedWrites).map((write) => write.split(" ")[1]));
    const unanswered = log.refusals.filter(
      ({ operation }) =>
        operation !== null && !answeredOperations.has(operation) && !excused.has(operation),
    );
    return {
      ok: !failures.length && !unproved.length && !untried.length && !unanswered.length,
      seed: first,
      runs,
      checks,
      failures,
      refusals: log.refusals,
      steps: stepCounts,
      faults: faultCounts,
      leftOut: [...leftOut].map(([name, reason]) => ({ name, reason })),
      compared,
      unproved,
      unanswered,
      writes: writeCounts,
      untried,
      refusedWrites: Object.fromEntries(
        [...refusedWrites].filter(([write]) => !writeCounts[write]),
      ),
      unreachedPlanLimits: plans?.unreached() ?? [],
    };
  };
  for (let run = 0; run < runs; run++) {
    const seed = first + run;
    const drawn = worldOf(seed);
    // The upgrade is a second run of the first seed, so a replay of a later seed finds its failure before it upgrades.
    for (const upgrade of run === 0 && options.upgrade
      ? [undefined, options.upgrade]
      : [undefined]) {
      const found = await violation(seed, drawn, upgrade, log, false);
      if (found) return report([await simplest(found, drawn, upgrade, false)]);
    }
  }
  if (bigToo) {
    // The last seed again, so a replay of it with one run comes here too.
    const seed = first + runs - 1;
    const drawn = worldOf(seed);
    const found = await violation(seed, drawn, undefined, log, true);
    if (found) return report([await simplest(found, drawn, undefined, true)]);
  }
  checks += progress.results().length;
  const lost = lostProgress();
  if (lost) return report([await simplest(lost.found, lost.drawn, lost.upgrade, lost.big)]);
  const result = report([]);
  if (!result.ok || !runs) return result;
  const held = rules.length + projections.length;
  // `create-clockify-addon --ready` looks for this line: a test that ends well without it checked no rule.
  if (held)
    console.log(
      `checkInvariants: ${held} ${held === 1 ? "rule" : "rules"} held in ${runs} ${runs === 1 ? "run" : "runs"}.`,
    );
  // It looks for these too. A job has no line when its run could not come again with a refused message.
  for (const [sender, { several, wentOn }] of senders) {
    const [job, service] = sender.split(" ");
    if (wentOn)
      console.log(
        `checkInvariants: the job ${job} went on to its other messages when ${service} refused one.`,
      );
    else if (!several)
      console.log(
        `checkInvariants: the job ${job} never had two messages for ${service} in one run.`,
      );
  }
  return result;
}

/** The words for a part of the world in a sentence. */
const PART_WORDS: Record<keyof InvariantSetting, string> = {
  timeZone: "the installing user's time zone",
  now: "the start of Clockify's clock",
  role: "the installing user's role",
  plan: "the plan",
  currency: "the currency",
  weekStart: "the installing user's week start",
  workspaceWeekStart: "the workspace's week start",
  processTimeZone: "the time zone of the add-on's process",
};

/** The world of a run as a sentence. */
function worldInWords(world: InvariantSetting): string {
  return (
    `The installing user is ${world.role === "owner" ? "the owner" : `an ${world.role}`}, in the time zone ` +
    `${world.timeZone}, whose week starts on ${world.weekStart}; the workspace is on the ${world.plan} plan and ` +
    `its currency is ${world.currency}, and its week starts on ${world.workspaceWeekStart}; Clockify's clock starts at ${world.now}; and the add-on's process is in ` +
    `the time zone ${world.processTimeZone}.`
  );
}

/** What a complete check did, in a few lines. The report has each number and each reason. */
function whatRan({
  compared,
  steps,
  faults,
  leftOut,
  unreachedPlanLimits,
}: InvariantReport): string[] {
  const fewest = Object.entries(compared)
    .sort(([, a], [, b]) => a - b)
    .at(0);
  const names = (counts: Readonly<Record<string, number>>) => Object.keys(counts);
  const ran = (counts: Readonly<Record<string, number>>) =>
    names(counts).filter((name) => counts[name]).length;
  const out = leftOut.map(({ name }) => name);
  const never = [
    ...names(steps).filter((name) => !steps[name]),
    ...names(faults).filter((name) => !faults[name]),
  ].filter((name) => !out.includes(name));
  return [
    ...(fewest ? [`The rule "${fewest[0]}" compared the fewest records: ${fewest[1]}.`] : []),
    `${ran(steps)} kinds of steps ran, and ${ran(faults)} kinds of faults met the add-on.`,
    ...(never.length ? [`Never came: ${never.join("; ")}.`] : []),
    ...(out.length ? [`Left out, with the reasons in report.leftOut: ${out.join("; ")}.`] : []),
    ...(unreachedPlanLimits.length
      ? [
          `No run reached these plan limits: ${unreachedPlanLimits
            .map(
              ({ operation, requiredPlan, needs }) =>
                `${operation} needs ${requiredPlan} for ${needs.join(", ")}`,
            )
            .join(
              "; ",
            )}. If the add-on can send one of these, let a step do it, with setting: { plan: "<a lower plan>" }, or raise minimalSubscriptionPlan.`,
        ]
      : []),
  ];
}

/**
 * Readable text for a report: each violation, the seed that replays it, the simplest world that still fails in words,
 * and its trace. Without a violation, what ran, in a few lines. Then each operation that the twin refused.
 */
export function formatInvariantReport(report: InvariantReport): string {
  return [
    report.ok
      ? `All invariants held: ${report.checks} checks in ${report.runs} runs.`
      : violations(report),
    ...report.unproved.map(
      ({ invariant, missing }) =>
        `Invariant "${invariant}" proved nothing: in ${report.runs} runs it compared no record. Missing: ${missing}. ` +
        "Add a step or a record that gives it one, or remove the rule.",
    ),
    ...report.untried.map((write) => {
      const [handler, operation] = write.split(" ");
      const refused = report.refusedWrites[write];
      if (operation === REQUEST && !report.writes[write])
        return (
          `No run sent anything to ${handler} in ${report.runs} runs, so a job that never sends would pass too. A connection test or a read of the service is no message. Add a step or a ` +
          `record after which something is due, or say why no run sends it: untriedWrites: { ${JSON.stringify(write)}: "<reason>" }.`
        );
      if (refused)
        return (
          `${handler} tried its write ${operation}, but ${refused}. So no rule saw what the write does, and more steps ` +
          `do not change that. Say so in the suite: untriedWrites: { ${JSON.stringify(write)}: "<reason>" }.`
        );
      return report.writes[write]
        ? `untriedWrites says that no run makes the write ${operation} of ${handler}, but ${operation === REQUEST ? "the service" : "Clockify"} took it ${report.writes[write]} times. Remove the line.`
        : `${handler} never made its write ${operation} in ${report.runs} runs, so no rule saw what it does. Add a step or a ` +
            `record after which it makes it, or say why no run does: untriedWrites: { ${JSON.stringify(write)}: "<reason>" }.`;
    }),
    // A failure of a rule can be the result of such a refusal, and the last lines name each one.
    ...(report.failures.length ? [] : report.unanswered).map(
      ({ operation, reason }) =>
        `The twin refused every ${String(operation)} of the add-on in ${report.runs} runs and answered none, so the rules prove ` +
        `nothing about what the add-on does with the answer. ${reason}`,
    ),
    ...(report.failures.length ? [] : whatRan(report)),
    ...report.refusals.map(formatRefusal),
  ].join("\n");
}

const violations = (report: InvariantReport) =>
  report.failures
    .map(
      (failure) =>
        `Invariant "${failure.invariant}" failed in ${failure.phase}` +
        (failure.step === undefined ? "" : ` after step ${failure.step}`) +
        `: ${failure.message}\nReplay with seed ${failure.seed} and runs 1. The simplest world that still fails: ` +
        `${worldInWords(failure.setting)} ` +
        (failure.needs.length
          ? `The failure needs ${failure.needs.map((part) => PART_WORDS[part]).join(" and ")}.\n`
          : "The failure needs no special part of the world.\n") +
        `Trace:\n  ${failure.trace.join("\n  ")}`,
    )
    .join("\n\n");

/** Throw with the formatted report unless every invariant held. */
export function assertInvariants(report: InvariantReport): void {
  if (!report.ok) throw new Error(formatInvariantReport(report));
}
