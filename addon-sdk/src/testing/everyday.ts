/**
 * What `checkInvariants` adds to every suite without being asked: the records of a real workspace and the steps that
 * people at Clockify take. They follow from the operations, events and jobs of the add-on. The faults are in
 * `everyday-faults.ts`.
 */
import type { CompiledAddon } from "../define";
import type { DefaultName, InvariantRandom, InvariantWorld } from "./invariants";
import { isRefusal } from "./refusals";
import type { VirtualTime } from "./virtual-time";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const HALF_HOUR = 30 * MINUTE;
const BIG_PEOPLE = 300;
const BIG_ENTRIES = 5_000;
const BIG_COPIES = 500;
/** More than one page of a list, whose pages have at most 200 rows in the kit's own helpers. */
const BIG_LIST = 250;

/** What the add-on declares, as far as the defaults follow from it. */
export interface Declared {
  readonly operations: readonly string[];
  readonly events: readonly string[];
  /** Whether a job runs on a schedule, so the add-on reads Clockify without a delivery. */
  readonly scheduled: boolean;
  /** Whether a job can give `ctx.deliver` a message for an outside service. */
  readonly messages: boolean;
  readonly entries: boolean;
  readonly projects: boolean;
  /** Each number of the managed settings, by the ID of its setting. */
  readonly numbers: ReadonlyMap<string, number>;
}

/** The numbers among settings, however deep the tabs and groups of a form hold them. */
export function numbersOf(value: unknown, found = new Map<string, number>()) {
  if (value === null || typeof value !== "object") return found;
  const { id: setting, value: number } = value as { id?: unknown; value?: unknown };
  if (typeof setting === "string" && typeof number === "number") found.set(setting, number);
  for (const item of Object.values(value)) numbersOf(item, found);
  return found;
}

/** The operations of every handler: each `uses` list of the definition, at any depth. */
function usesOf(value: unknown, found: Set<string>, seen: Set<object>) {
  if (value === null || typeof value !== "object" || seen.has(value)) return;
  seen.add(value);
  for (const [key, item] of Object.entries(value))
    if (key === "uses" && Array.isArray(item)) for (const name of item) found.add(String(name));
    else usesOf(item, found, seen);
}

export function declared(
  { definition }: CompiledAddon,
  manifest: {
    readonly webhooks?: readonly { readonly event: string }[];
    readonly settings?: unknown;
  },
): Declared {
  const operations = new Set<string>();
  usesOf(definition, operations, new Set());
  const events = (manifest.webhooks ?? []).map(({ event }) => event);
  const touches = (operation: RegExp, event: RegExp) =>
    [...operations].some((name) => operation.test(name)) || events.some((name) => event.test(name));
  return {
    operations: [...operations].sort(),
    events,
    scheduled: Object.values(definition.jobs ?? {}).some(
      (job) => (job as { every?: unknown }).every !== undefined,
    ),
    messages:
      Object.keys(definition.jobs ?? {}).length > 0 &&
      Object.values(definition.outside ?? {}).some(({ sends }) => Boolean(sends?.length)),
    entries: touches(/^(?:timeEntries|reports)\./, /TIME_ENTRY|TIMER/),
    projects: touches(/^(?:projects|reports)\./, /PROJECT/),
    numbers: numbersOf(manifest.settings),
  };
}

const iso = (at: number) => new Date(at).toISOString().replace(".000Z", "Z");
/** The kinds of the records' IDs. No other seeded record has an ID that starts like these. */
const id = (kind: "a" | "b" | "c" | "d" | "e" | "f", index: number) =>
  `eda1${kind}${index.toString(16).padStart(19, "0")}`;

const NAMESAKE = id("a", 1);
const OTHER_NAMESAKE = id("a", 2);
const LEFT = id("a", 3);
const MANAGER = id("a", 4);
const TIMEKEEPER = id("a", 5);
const CLIENT = id("b", 1);
const WITH_CLIENT = id("c", 1);
const WITHOUT_CLIENT = id("c", 2);
const ARCHIVED = id("c", 3);
/** Whether the harness made the record, so an author's steps and rules do not count on it. */
const seeded = (record: string) => record.startsWith("eda1");

type Row = Readonly<Record<string, unknown>>;
type Seed = Readonly<Record<string, readonly Row[]>>;

const person = (index: string, name: string, role?: string, membershipStatus = "ACTIVE"): Row => ({
  id: index,
  name,
  email: `${index}@example.com`,
  status: "ACTIVE",
  roles: role ? [{ role }] : [],
  settings: { weekStart: "MONDAY", timeZone: "UTC" },
  // Clockify's list keeps the account's status: that a person left shows in the membership.
  memberships: [{ userId: index, membershipType: "WORKSPACE", membershipStatus }],
});
const project = (index: string, name: string, more: Row = {}): Row => ({
  id: index,
  name,
  clientId: "",
  clientName: "",
  billable: false,
  public: true,
  archived: false,
  color: "#03A9F4",
  template: false,
  ...more,
});
const entry = (
  index: number,
  start: number,
  ms: number | null,
  currency: string,
  more: Row = {},
): Row => ({
  id: id("d", index),
  description: "Everyday work",
  projectId: null,
  taskId: null,
  tagIds: [],
  billable: false,
  type: "REGULAR",
  isLocked: false,
  hourlyRate: { amount: 0, currency },
  costRate: { amount: 0, currency },
  timeInterval: {
    start: iso(start),
    end: ms === null ? null : iso(start + ms),
    duration: ms === null ? null : `PT${ms / MINUTE}M`,
  },
  ...more,
});

/** Clockify documents the team manager from this plan on. */
const WITHOUT_MANAGERS = ["FREE", "BASIC"];
/**
 * Records for which the emulator refuses a whole report: no recording shows how a report has them. An add-on that
 * reads reports runs without them, and the check names each one.
 */
const IN_NO_REPORT = {
  running: "the record of a running timer",
  pause: "the record of a break",
  archived: "the record of an entry on an archived project",
  midnight: "the records of entries over midnight and over the end of a week",
} as const;
const readsReports = ({ operations }: Declared) =>
  operations.some((name) => name.startsWith("reports."));
const NO_REPORT = "the emulator has no recorded report that contains one";
/** The ordinary records that this add-on does without. */
export const missingRecords = (facts: Declared) =>
  facts.entries && readsReports(facts)
    ? Object.values(IN_NO_REPORT).map((name) => ({ name, reason: NO_REPORT }))
    : [];

/** The records that a real workspace has before the add-on is installed. */
export function ordinaryRecords(
  now: number,
  { plan, currency }: { readonly plan: string; readonly currency: string },
  facts: Declared,
): Seed {
  const { entries, projects } = facts;
  const minute = Math.floor(now / MINUTE) * MINUTE;
  const midnight = Math.floor(now / DAY) * DAY;
  // 1970-01-01 was a Thursday: day 0 is three days after a Monday.
  const monday = midnight - ((midnight / DAY + 3) % 7) * DAY;
  const yesterday = midnight - DAY + 9 * HOUR;
  return {
    users: [
      person(NAMESAKE, "Everyday Person"),
      person(OTHER_NAMESAKE, "Everyday Person"),
      person(LEFT, "Everyday Leaver", undefined, "INACTIVE"),
      person(
        MANAGER,
        "Everyday Manager",
        WITHOUT_MANAGERS.includes(plan) ? undefined : "TEAM_MANAGER",
      ),
      person(TIMEKEEPER, "Everyday Timekeeper"),
    ],
    ...((entries || projects) && {
      clients: [{ id: CLIENT, name: "Everyday client", archived: false }],
      projects: [
        project(WITH_CLIENT, "Everyday project", {
          clientId: CLIENT,
          clientName: "Everyday client",
        }),
        project(WITHOUT_CLIENT, "Everyday project"),
        project(ARCHIVED, "Everyday archive", { archived: true }),
      ],
    }),
    ...(entries && {
      entries: [
        entry(1, yesterday + MINUTE, HOUR, currency, { userId: NAMESAKE, projectId: WITH_CLIENT }),
        entry(2, yesterday + 2 * MINUTE, HOUR, currency, {
          userId: OTHER_NAMESAKE,
          projectId: WITHOUT_CLIENT,
        }),
        entry(3, yesterday + 3 * MINUTE, HOUR, currency, { userId: LEFT, projectId: WITH_CLIENT }),
        ...(readsReports(facts)
          ? []
          : [
              entry(5, yesterday + 3 * HOUR, HALF_HOUR, currency, { type: "BREAK" }),
              entry(4, yesterday + 4 * MINUTE, HOUR, currency, {
                userId: MANAGER,
                projectId: ARCHIVED,
              }),
              entry(6, midnight - HALF_HOUR, HOUR, currency, { userId: OTHER_NAMESAKE }),
              entry(7, monday - HALF_HOUR, HOUR, currency, { userId: NAMESAKE }),
              entry(8, minute - 2 * HOUR, null, currency, { userId: TIMEKEEPER }),
            ]),
      ],
    }),
  };
}

/** The people above belong to the workspace, whose ID the emulator knows. */
export function joinWorkspace(users: readonly Row[], targetId: string) {
  for (const user of users)
    if (seeded(String(user.id)))
      for (const membership of user.memberships as object[])
        Object.assign(membership, { targetId });
}

/**
 * The records of one big workspace, beside the ordinary ones. No two entries start at the same second, because no
 * recorded report shows the order of such entries.
 */
export function bigRecords(now: number, currency: string, facts: Declared): Seed {
  const day = Math.floor(now / DAY) * DAY - DAY + 9 * HOUR;
  const many = (length: number, make: (index: number) => Row) =>
    Array.from({ length }, (_, index) => make(index));
  const lists = (resource: string) =>
    facts.operations.some((name) => name.startsWith(`${resource}.list`));
  return {
    users: many(BIG_PEOPLE, (index) => person(id("e", index), `Everyday Person ${index}`)),
    ...(lists("clients") && {
      clients: many(BIG_LIST, (index) => ({
        id: id("b", 0x1000 + index),
        name: `Everyday client ${index}`,
        archived: false,
      })),
    }),
    ...(lists("projects") && {
      projects: many(BIG_LIST, (index) =>
        project(id("c", 0x1000 + index), `Everyday project ${index}`),
      ),
    }),
    ...(lists("tags") && {
      tags: many(BIG_LIST, (index) => ({
        id: id("f", index),
        name: `Everyday tag ${index}`,
        archived: false,
      })),
    }),
    ...(facts.entries && {
      entries: many(BIG_ENTRIES, (index) =>
        index < BIG_COPIES
          ? entry(0x1000 + index, day + index * 1000, HALF_HOUR, currency)
          : entry(0x1000 + index, day + index * 1000 - (index % 25) * DAY, HALF_HOUR, currency, {
              userId: id("e", index % BIG_PEOPLE),
              description: `Everyday work ${index}`,
            }),
      ),
    }),
  };
}

/** The author's records and the harness's, list by list. */
export function joinSeeds(own: unknown, ...added: readonly Seed[]): Record<string, unknown> {
  const joined: Record<string, unknown> = { ...(own as Record<string, unknown> | undefined) };
  for (const seed of added)
    for (const [list, rows] of Object.entries(seed))
      joined[list] = [...((joined[list] as Row[] | undefined) ?? []), ...rows];
  return joined;
}

/** A step cannot run here: the twin has no answer, or the world of the run forbids it. */
export class NotPossible extends Error {}

/** The people who are in the workspace, so that they can send a request. */
export function isPresent(user: Row): boolean {
  const memberships = user.memberships as
    readonly { membershipType?: string; membershipStatus?: string }[] | null | undefined;
  return (
    user.status === "ACTIVE" &&
    !memberships?.some(
      ({ membershipType, membershipStatus }) =>
        membershipType === "WORKSPACE" && membershipStatus === "INACTIVE",
    )
  );
}

export interface TwinEntry {
  readonly id: string;
  readonly userId: string;
  readonly description?: string | null;
  readonly projectId?: string | null;
  readonly tagIds?: readonly string[] | null;
  readonly timeInterval: { readonly start: string; readonly end?: string | null };
}

/** The people of the default steps. They change only records that the harness made. */
export class People {
  private readonly made = new Set<string>();
  private earlier = new Set<string>();
  private lengths: number;
  /** The description that a person last gave an entry. */
  readonly saved = new Map<string, unknown>();
  /** The numbers that the settings have now. */
  readonly numbers: Map<string, number>;
  constructor(
    readonly world: InvariantWorld,
    readonly random: InvariantRandom,
    readonly facts: Declared,
  ) {
    this.numbers = new Map(facts.numbers);
    this.lengths = random.int(3);
  }

  /** Whether the harness made the record. */
  owns(entryId: string) {
    return seeded(entryId) || this.made.has(entryId);
  }

  /** Whether a fault may change the entry: the harness made it, or it came during the default step that runs. */
  mayChange(entryId: string) {
    return this.owns(entryId) || !this.earlier.has(entryId);
  }

  /** A default step begins. A delivery of a new entry comes before the answer that names the entry. */
  begin() {
    this.earlier = new Set((this.world.clock.state.entries as TwinEntry[]).map(({ id }) => id));
  }

  entry(entryId: string): TwinEntry | undefined {
    return (this.world.clock.state.entries as TwinEntry[]).find(({ id }) => id === entryId);
  }

  async send(userId: string, method: string, path: string, body?: unknown) {
    const { clock, workspaceId } = this.world;
    // A refusal of the emulator leaves the step out. `world.userFetch` ends the run for it.
    const person = clock.asUser(userId, { settings: clock.settings, scope: clock.scope });
    const response = await person.fetch(
      new Request(`${clock.url}/workspaces/${workspaceId}${path}`, {
        method,
        headers: { "x-api-key": "local", "content-type": "application/json" },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      }),
    );
    const text = await response.text();
    if (!response.ok) {
      let message = text;
      try {
        message = String((JSON.parse(text) as { message?: unknown }).message);
      } catch {
        // The body is no JSON: its text is the reason.
      }
      throw new NotPossible(
        isRefusal(response)
          ? `the emulator cannot answer ${message}`
          : `Clockify refuses ${method} ${path.replace(/[0-9a-f]{24}/g, "{id}")} with HTTP ${response.status}: ${message}`,
      );
    }
    const row = (text ? JSON.parse(text) : {}) as Row;
    if (method === "POST" && typeof row.id === "string") this.made.add(row.id);
    return row;
  }

  /** Change an entry the way Clockify's own pages do, where the public API has no request for it. */
  async act(
    change: "timeEntries.restore" | "timeEntries.split",
    timeEntryId: string,
    more: Row = {},
  ) {
    const clock = this.world.clock as unknown as {
      act(change: string, input: object): Promise<{ record: unknown }>;
    };
    const { record } = await clock.act(change, { timeEntryId, ...more });
    for (const row of [record].flat() as TwinEntry[]) this.made.add(row.id);
  }

  /** The last whole minute. */
  minute() {
    return Math.floor(this.world.clock.now() / MINUTE) * MINUTE;
  }

  /** The installing user or another member, whoever is free to log time. */
  someone() {
    const free = this.world.people();
    const { userId } = this.world.clock;
    // The installing user comes more often: only for them the emulator takes every entry.
    const known = [userId, userId, NAMESAKE].filter((user) => free.includes(user));
    const user = this.random.pick(known) ?? free[0];
    if (!user) throw new NotPossible("nobody in the workspace is free to log time");
    return user;
  }

  async log(
    start: number,
    end: number | null,
    userId = this.someone(),
    more: Row = {},
  ): Promise<TwinEntry> {
    const row = (await this.send(userId, "POST", "/time-entries", {
      start: iso(start),
      ...(end !== null && { end: iso(end) }),
      description: "Everyday work",
      ...more,
    })) as unknown as TwinEntry;
    this.world.note(`${userId} saved ${row.id}`);
    return row;
  }

  /**
   * How long an entry is: some minutes, or a long day. A number in the settings is often a limit in minutes or hours, so
   * an entry can also be exactly that long, or a second shorter or longer.
   */
  length() {
    const limits = [...this.numbers.values()]
      .flatMap((number) => [number * MINUTE, number * HOUR])
      .map((ms) => Math.round(ms / 1_000) * 1_000)
      .filter((ms) => ms >= MINUTE && ms < DAY)
      .flatMap((ms) => [ms, ms - 1_000, ms + 1_000]);
    const lengths = [limits, [2 * MINUTE, 45 * MINUTE, HOUR], [11 * HOUR]]
      // No recorded report has an entry over the end of its range, and a long one can cross it.
      .map((group) => group.filter((ms) => ms <= HOUR || !readsReports(this.facts)))
      .filter((group) => group.length);
    // Entries that follow each other are of another kind each.
    return this.random.pick(lengths[this.lengths++ % lengths.length]!)!;
  }

  /** When work ended: in the last hours, or a day or a week ago. The second is a random one, so no two are alike. */
  ended() {
    const days = this.random.pick([0, 0, 1, 7])!;
    const early = this.random.int(7_200) * 1_000;
    if (!readsReports(this.facts)) return this.minute() - days * DAY - early;
    // Early in the UTC afternoon it is the same day in every zone of the runs, so the entry is within one day.
    const afternoon = Math.floor(this.minute() / DAY) * DAY + 14 * HOUR - early;
    return afternoon - (days + (afternoon < this.minute() ? 0 : 1)) * DAY;
  }

  /** The projects that everybody can log time on, the author's too, or none. */
  onProject(userId: string): Row {
    const { clock } = this.world;
    // The emulator knows from the installing user alone that Clockify takes an entry on such a project.
    if (userId !== clock.userId || this.random.chance(0.2)) return {};
    const open = (clock.state.projects as { id: string; archived?: boolean; public?: boolean }[])
      .filter((item) => !item.archived && item.public)
      .map((item) => item.id);
    // The projects of the suite are the ones that its rules are about.
    const own = open.filter((project) => !seeded(project));
    const projectId = this.random.pick(own.length ? own : open);
    return projectId ? { projectId } : {};
  }

  /** An entry of the last days. */
  recent(userId = this.someone()) {
    const end = this.ended();
    return this.log(end - this.length(), end, userId, this.onProject(userId));
  }

  /** Save the whole entry with a change, as Clockify's own form does. */
  async edit(entryId: string, change: Row) {
    const held = this.entry(entryId);
    if (!held) throw new NotPossible("the entry is not in the workspace");
    const { start, end } = held.timeInterval;
    const body: Row = {
      start,
      ...(end && { end }),
      description: held.description ?? "",
      projectId: held.projectId ?? null,
      tagIds: held.tagIds ?? [],
      ...change,
    };
    this.saved.set(entryId, body.description);
    try {
      await this.send(held.userId, "PUT", `/time-entries/${entryId}`, body);
    } catch (error) {
      // Clockify did not take the edit, so nobody waits for it to stay.
      this.saved.delete(entryId);
      throw error;
    }
  }
}

/** What a default step needs of the running harness. */
export interface Everyday extends People {
  readonly time: VirtualTime;
  /** Stop the add-on, do the work, and start it again. */
  down(work: () => Promise<void>): Promise<void>;
  /** Change what `world.setting` says of the installing user. */
  live(timeZone: string, weekStart: "MONDAY" | "SUNDAY" | "SATURDAY"): void;
}

export interface EverydayStep {
  readonly name: DefaultName;
  /** Whether it can happen to this add-on, or why it is left out. */
  readonly applies: (facts: Declared) => boolean | string;
  /** Clockify delivers an event of an entry in this step, so the faults of deliveries and of writes can happen. */
  readonly entry?: boolean;
  /** One entry changes more than once, so the order of its deliveries matters. */
  readonly again?: boolean;
  /** Time passes, so the scheduled jobs run after it. */
  readonly time?: boolean;
  run(people: Everyday): Promise<void>;
}

const onEntries = ({ entries }: Declared) => entries;
const inTime = ({ scheduled, entries }: Declared) => scheduled || entries;

const passes = (name: DefaultName, days: (now: Date) => number): EverydayStep => ({
  name,
  applies: inTime,
  time: true,
  async run({ world }) {
    await world.advance(days(new Date(world.clock.now())) * DAY);
  },
});

/** The records that every run gets. An author can leave them out, and they have no weight. */
export const EVERYDAY_RECORDS = [
  "the ordinary records of a workspace",
  "one big workspace",
] as const satisfies readonly DefaultName[];

/** The steps in the order in which consecutive slots take them. */
export const EVERYDAY_STEPS: readonly EverydayStep[] = [
  {
    name: "a person starts a timer and stops it",
    applies: onEntries,
    entry: true,
    again: true,
    async run(people) {
      const user = people.someone();
      const end = people.ended();
      await people.log(end - people.length(), null, user, people.onProject(user));
      await people.send(user, "PATCH", `/user/${user}/time-entries`, { end: iso(end) });
    },
  },
  {
    name: "a person deletes an entry and restores it",
    applies: onEntries,
    entry: true,
    again: true,
    async run(people) {
      const { id: entryId, userId } = await people.recent();
      await people.send(userId, "DELETE", `/time-entries/${entryId}`);
      await people.act("timeEntries.restore", entryId);
    },
  },
  {
    name: "a person logs an entry",
    applies: onEntries,
    entry: true,
    async run(people) {
      await people.recent();
    },
  },
  passes("a week passes", () => 7),
  {
    name: "a person splits an entry",
    applies: onEntries,
    entry: true,
    async run(people) {
      const { id: entryId, timeInterval } = await people.recent();
      const start = Date.parse(timeInterval.start);
      const half = Math.floor((Date.parse(timeInterval.end!) - start) / 2_000) * 1_000;
      await people.act("timeEntries.split", entryId, { at: iso(start + half) });
    },
  },
  {
    name: "a person edits an entry to nothing and back",
    applies: onEntries,
    entry: true,
    again: true,
    async run(people) {
      const { id: entryId, timeInterval } = await people.recent();
      await people.edit(entryId, { description: "", tagIds: [], end: timeInterval.start });
      await people.edit(entryId, { description: "Everyday work", end: timeInterval.end });
    },
  },
  {
    name: "the installing user changes the time zone and the week start",
    applies: () => true,
    async run(people) {
      const zone = people.random.pick(["America/New_York", "Asia/Kolkata", "Europe/Belgrade"])!;
      people.live(zone, people.random.pick(["MONDAY", "SUNDAY", "SATURDAY"] as const)!);
      people.world.note(`the installing user lives in ${zone}`);
    },
  },
  {
    name: "a person duplicates an entry",
    applies: onEntries,
    entry: true,
    async run(people) {
      const { id: entryId, userId } = await people.recent();
      await people.send(userId, "POST", `/user/${userId}/time-entries/${entryId}/duplicate`);
    },
  },
  {
    name: "the add-on is down for three weeks",
    applies: inTime,
    time: true,
    async run(people) {
      const { facts, world } = people;
      await people.down(async () => {
        // Without a scheduled job nothing tells the add-on what it missed, so only time passes.
        if (facts.entries && facts.scheduled) {
          const gone = await people.recent();
          await people.recent();
          await people.send(gone.userId, "DELETE", `/time-entries/${gone.id}`);
        }
        await world.advance(21 * DAY);
      });
    },
  },
  {
    name: "a person moves an entry to another project and day",
    applies: onEntries,
    entry: true,
    again: true,
    async run(people) {
      const { clock } = people.world;
      const { id: entryId, timeInterval } = await people.recent(clock.userId);
      const back = (at: string) => iso(Date.parse(at) - 8 * DAY);
      await people.edit(entryId, { projectId: WITH_CLIENT });
      await people.edit(entryId, {
        projectId: WITHOUT_CLIENT,
        start: back(timeInterval.start),
        end: back(timeInterval.end!),
      });
    },
  },
  passes("a month passes", (now) =>
    Math.ceil((Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1) - now.getTime()) / DAY),
  ),
  {
    name: "a person logs an entry over midnight",
    applies: (facts) => facts.entries && (!readsReports(facts) || NO_REPORT),
    entry: true,
    async run(people) {
      const midnight = Math.floor(people.minute() / DAY) * DAY - DAY;
      await people.log(midnight - HALF_HOUR, midnight + HALF_HOUR);
    },
  },
  {
    name: "an admin sets a project's rate to 0 or back",
    applies: ({ projects }) => projects,
    async run(people) {
      const { userId } = people.world.clock;
      for (const amount of people.random.chance(0.5) ? [5_000, 0] : [0, 5_000])
        await people.send(userId, "PUT", `/projects/${WITH_CLIENT}`, {
          name: "Everyday project",
          isPublic: true,
          hourlyRate: { amount },
        });
    },
  },
  passes("a year passes", (now) =>
    Math.ceil((Date.UTC(now.getUTCFullYear() + 1, 0, 1) - now.getTime()) / DAY),
  ),
];
