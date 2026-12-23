/**
 * What `checkInvariants` adds to every suite without being asked: the records of a real workspace and the steps that
 * people at Clockify take. They follow from the operations, events and jobs of the add-on. The faults are in
 * `everyday-faults.ts`.
 */
import { absences } from "./absences";
import type { CompiledAddon } from "../define";
import type { DefaultName, InvariantRandom, InvariantWorld } from "./invariants";
import type { InvariantEntry } from "./records";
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
  /** The managed settings with their first values, by ID. */
  readonly settings: ReadonlyMap<string, Setting>;
}

interface Setting {
  readonly id: string;
  readonly name: string;
  readonly value: unknown;
}

/** The settings of a form, however deep its tabs and groups hold them. */
export function settingsOf(value: unknown, found = new Map<string, Setting>()) {
  if (value === null || typeof value !== "object") return found;
  const { id: setting, name, value: held } = value as Partial<Setting>;
  if (typeof setting === "string" && held !== undefined)
    found.set(setting, { id: setting, name: String(name), value: held });
  for (const item of Object.values(value)) settingsOf(item, found);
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
    settings: settingsOf(manifest.settings),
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
/** The policy for time off that every emulator has. */
const POLICY = "000000000000000000000f01";
const REQUEST = id("f", 0x2000);
const TIMESHEET = id("f", 0x2001);
const seeded = (record: string) => record.startsWith("eda1");

type Row = Readonly<Record<string, unknown>>;
type Seed = Readonly<Record<string, readonly Row[]>>;

const person = (
  index: string,
  name: string,
  roles: readonly Row[] = [],
  membershipStatus = "ACTIVE",
): Row => ({
  id: index,
  name,
  email: `${index}@example.com`,
  status: "ACTIVE",
  roles,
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
/** The role of a team manager, with the people of the team as Clockify's user list names them. */
const LEADS = {
  role: "TEAM_MANAGER",
  entities: [
    { id: NAMESAKE, name: "Everyday Person" },
    { id: OTHER_NAMESAKE, name: "Everyday Person" },
    { id: LEFT, name: "Everyday Leaver" },
    { id: TIMEKEEPER, name: "Everyday Timekeeper" },
  ],
};
/** The emulator answers these for a person who works from Monday to Friday only, because each recording has such a person. */
const COUNT_WORKING_DAYS = new Set([
  "holidays.create",
  "holidays.update",
  "scheduling.changeRecurringPeriod",
  "scheduling.copy",
  "scheduling.createRecurring",
  "scheduling.updateRecurring",
  "timeOff.changeTimeOffRequestStatus",
  "timeOff.submit",
  "timeOff.submitForUser",
]);
const countsWorkingDays = ({ operations }: Declared) =>
  operations.some((operation) => COUNT_WORKING_DAYS.has(operation));
/** Whether it matters to the add-on on which days a person works: it reads them, or a job sends messages on a schedule. */
const meetsFreeDays = ({ operations, scheduled, messages }: Declared) =>
  operations.includes("memberProfiles.get") || (scheduled && messages);
/** Whether a job sends messages, and the add-on hears of a decision on a request of this kind. */
const hears = ({ messages, events }: Declared, event: string) => messages && events.includes(event);
export const hearsOfTimeOff = (facts: Declared) => hears(facts, "TIME_OFF_REQUEST_APPROVED");
export const hearsOfTimesheets = (facts: Declared) =>
  hears(facts, "APPROVAL_REQUEST_STATUS_UPDATED");
/** The emulator takes no approval request of a person whose week starts on Sunday, or who moved after an earlier one. */
export const usesApprovals = ({ operations }: Declared) =>
  operations.some((name) => name.startsWith("approvals."));
const readsAttendance = ({ operations }: Declared) => operations.includes("reports.attendance");
/** The ordinary records that this add-on does without. */
export const missingRecords = (facts: Declared) => [
  ...(readsAttendance(facts)
    ? [
        {
          name: "the record of a running timer",
          reason: "the emulator has no recorded attendance report of a day that contains one",
        },
      ]
    : []),
  ...(meetsFreeDays(facts) && countsWorkingDays(facts)
    ? [
        {
          name: "a person who works part time",
          reason:
            "the emulator has no recording that counts the working days of such a person, and the add-on calls an operation that counts them",
        },
      ]
    : []),
];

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
      person(LEFT, "Everyday Leaver", [], "INACTIVE"),
      person(MANAGER, "Everyday Manager", WITHOUT_MANAGERS.includes(plan) ? [] : [LEADS]),
      person(TIMEKEEPER, "Everyday Timekeeper"),
    ],
    ...(meetsFreeDays(facts) &&
      !countsWorkingDays(facts) && {
        memberProfiles: [{ id: OTHER_NAMESAKE, workingDays: ["MONDAY", "TUESDAY", "WEDNESDAY"] }],
      }),
    // Somebody waits for an answer about this week and the next one.
    ...((hearsOfTimeOff(facts) || facts.operations.includes("timeOff.list")) && {
      timeOffRequests: [
        ...(hearsOfTimeOff(facts)
          ? [
              {
                id: REQUEST,
                policyId: POLICY,
                userId: NAMESAKE,
                timeUnit: "DAYS",
                status: { statusType: "PENDING" },
                timeOffPeriod: {
                  period: { start: iso(monday), end: iso(monday + 12 * DAY - 1_000) },
                  halfDay: false,
                },
              },
            ]
          : []),
        ...(facts.operations.includes("timeOff.list") ? absences(TIMEKEEPER, monday) : []),
      ],
    }),
    // The emulator lists a timesheet when each entry of its week has a project, so it is one of a week without entries.
    ...(hearsOfTimesheets(facts) && {
      approvals: [
        {
          id: TIMESHEET,
          dateRange: { start: iso(monday - 42 * DAY), end: iso(monday - 35 * DAY - 1_000) },
          owner: {
            userId: NAMESAKE,
            userName: "Everyday Person",
            timeZone: "UTC",
            startOfWeek: "MONDAY",
          },
          status: {
            state: "PENDING",
            updatedBy: NAMESAKE,
            updatedByUserName: "Everyday Person",
            updatedAt: iso(monday - 35 * DAY),
            note: "",
          },
          type: "TIMESHEET",
        },
      ],
    }),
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
        entry(4, yesterday + 4 * MINUTE, HOUR, currency, { userId: MANAGER, projectId: ARCHIVED }),
        entry(5, yesterday + 3 * HOUR, HALF_HOUR, currency, { type: "BREAK" }),
        entry(6, midnight - HALF_HOUR, HOUR, currency, { userId: OTHER_NAMESAKE }),
        entry(7, monday - HALF_HOUR, HOUR, currency, { userId: NAMESAKE }),
        ...(readsAttendance(facts)
          ? []
          : [entry(8, minute - 2 * HOUR, null, currency, { userId: TIMEKEEPER })]),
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

/** Wait for the effect of a request, at most 100 turns: it can be refused, or wait for work of the add-on. */
export async function until(done: () => boolean) {
  for (let turn = 0; turn < 100 && !done(); turn++)
    await new Promise<void>((resolve) => void setTimeout(resolve, 1));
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

/** The people of the default steps. They change only records that the harness made. */
export class People {
  private readonly made = new Set<string>();
  private earlier = new Set<string>();
  private lengths: number;
  /** The description that a person last gave an entry. */
  readonly saved = new Map<string, unknown>();
  /** The settings as they are now. */
  readonly settings: Map<string, Setting>;
  /** Changes of people whose deliveries can still be on the way. */
  private readonly changes: Promise<unknown>[] = [];
  constructor(
    readonly world: InvariantWorld,
    readonly random: InvariantRandom,
    readonly facts: Declared,
  ) {
    this.settings = new Map(facts.settings);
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
    this.earlier = new Set(this.world.clock.state.entries.map(({ id }) => id));
  }

  entry(entryId: string): InvariantEntry | undefined {
    return this.world.clock.state.entries.find(({ id }) => id === entryId);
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

  /** Make a change that Clockify's own pages make, and for which the public API has no request. */
  async act(
    change: "timeEntries.restore" | "timeEntries.split" | "workspaces.joinUser",
    input: Row,
  ) {
    const clock = this.world.clock as unknown as {
      act(change: string, input: object): Promise<{ record: unknown }>;
    };
    const { record } = await clock.act(change, input);
    for (const row of [record].flat() as InvariantEntry[]) this.made.add(row.id);
  }

  /** Somebody accepts an invitation to the workspace. */
  async join() {
    const { clock, workspaceId } = this.world;
    const users = clock.state.users as Row[];
    const index = id("a", 0x100 + users.length);
    const invited = person(index, "Everyday Newcomer");
    joinWorkspace([invited], workspaceId);
    users.push(invited);
    await this.act("workspaces.joinUser", { userId: index });
    return index;
  }

  /** The last whole minute. */
  minute() {
    return Math.floor(this.world.clock.now() / MINUTE) * MINUTE;
  }

  /** The people for whom the emulator takes every change of an entry, when they are free to log time. */
  private known() {
    const free = this.world.people();
    return [this.world.clock.userId, NAMESAKE].filter((user) => free.includes(user));
  }

  /** The installing user or another member, whoever is free to log time. */
  someone() {
    const [first, ...others] = this.known();
    // The installing user comes more often: only for them the emulator takes every entry.
    const user = this.random.pick([first, first, ...others]) ?? this.world.people()[0];
    if (!user) throw new NotPossible("nobody in the workspace is free to log time");
    return user;
  }

  async log(
    start: number,
    end: number | null,
    userId = this.someone(),
    more: Row = {},
  ): Promise<InvariantEntry> {
    const row = (await this.send(userId, "POST", "/time-entries", {
      start: iso(start),
      ...(end !== null && { end: iso(end) }),
      description: "Everyday work",
      ...more,
    })) as unknown as InvariantEntry;
    this.world.note(`${userId} saved ${row.id}`);
    return row;
  }

  /**
   * How long an entry is: some minutes, or a long day. A number in the settings is often a limit in minutes or hours, so
   * an entry can also be exactly that long, or a second shorter or longer.
   */
  length() {
    const limits = [...this.settings.values()]
      .flatMap(({ value }) => (typeof value === "number" ? [value * MINUTE, value * HOUR] : []))
      .map((ms) => Math.round(ms / 1_000) * 1_000)
      .filter((ms) => ms >= MINUTE && ms < DAY)
      .flatMap((ms) => [ms, ms - 1_000, ms + 1_000]);
    const lengths = [limits, [2 * MINUTE, 45 * MINUTE, HOUR], [11 * HOUR]].filter(
      (group) => group.length,
    );
    // Entries that follow each other are of another kind each.
    return this.random.pick(lengths[this.lengths++ % lengths.length]!)!;
  }

  /** When work ended: some days ago. The second is a random one, so no two are alike. */
  private ended(days: number) {
    return this.minute() - days * DAY - this.random.int(7_200) * 1_000;
  }

  /** The projects that everybody can log time on, the author's too, or none. */
  private onProject(userId: string): Row {
    const { clock } = this.world;
    // The emulator knows from the installing user alone that Clockify takes an entry on such a project.
    if (userId !== clock.userId || this.random.chance(0.2)) return {};
    const open = this.openProjects();
    // The projects of the suite are the ones that its rules are about.
    const own = open.filter((project) => !seeded(project));
    const projectId = this.random.pick(own.length ? own : open);
    return projectId ? { projectId } : {};
  }

  private openProjects() {
    const all = this.world.clock.state.projects as readonly {
      id: string;
      archived?: boolean;
      public?: boolean;
    }[];
    return all.filter((item) => !item.archived && item.public).map((item) => item.id);
  }

  /**
   * Who worked, when and on what. Every second time it is the person, the day and the project of an entry of the suite,
   * because its rules look there, unless that day is more than `within` days ago.
   */
  work(userId?: string, within = Infinity) {
    const free = this.world.people();
    const today = Math.floor(this.minute() / DAY);
    const ago = ({ timeInterval: { end } }: InvariantEntry) =>
      Math.max(0, today - Math.floor(Date.parse(end!) / DAY));
    const like = this.random.chance(0.5)
      ? this.random.pick(
          this.world.clock.state.entries.filter(
            (item) =>
              !this.owns(item.id) &&
              item.timeInterval.end &&
              ago(item) <= within &&
              free.includes(userId ?? item.userId),
          ),
        )
      : undefined;
    const user = userId ?? like?.userId ?? this.someone();
    const days = like
      ? ago(like)
      : this.random.pick([0, 0, 1, 7].filter((some) => some <= within))!;
    const end = this.ended(days);
    const projectId = like?.projectId;
    const more =
      projectId && user === this.world.clock.userId && this.openProjects().includes(projectId)
        ? { projectId }
        : this.onProject(user);
    return { user, start: end - this.length(), end, more };
  }

  /** A person logs an entry. It ends in the last days, or on the day of an entry of the suite, as `work` says. */
  recent(userId?: string, within?: number) {
    const { user, start, end, more } = this.work(userId, within);
    return this.log(start, end, user, more);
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
      // A task belongs to its project.
      ...((!("projectId" in change) || change.projectId === held.projectId) &&
        held.taskId && { taskId: held.taskId }),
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

  /**
   * Somebody halves or deletes an entry of the harness. When `about` names an entry of the harness by its ID, it is that
   * one. The add-on has the delivery when this returns. If the delivery has to wait for work of the add-on, only
   * Clockify has the change, and `changed` waits for the rest. The result says what the person did.
   */
  async change(random: InvariantRandom, about: string): Promise<string | undefined> {
    const known = this.known();
    const entries = this.world.clock.state.entries.filter(
      (item) => this.owns(item.id) && item.timeInterval.end && known.includes(item.userId),
    );
    const named = entries.filter((item) => about.includes(item.id));
    const entry = random.pick(named.length ? named : entries);
    if (!entry) return undefined;
    const { id: entryId, userId, timeInterval } = entry;
    const [start, end] = [timeInterval.start, timeInterval.end!].map((at) => Date.parse(at));
    const half = start! + Math.floor((end! - start!) / 2_000) * 1_000;
    const deletes = random.chance(0.5);
    let over = false;
    this.changes.push(
      (deletes
        ? this.send(userId, "DELETE", `/time-entries/${entryId}`)
        : this.edit(entryId, { end: iso(half) })
      )
        .catch(() => undefined)
        .then(() => {
          over = true;
        }),
    );
    await until(() => over);
    const now = this.entry(entryId)?.timeInterval.end;
    const taken = deletes ? !now : Date.parse(now!) === half;
    return taken ? `${userId} ${deletes ? "deletes" : "halves"} ${entryId}` : undefined;
  }

  /**
   * The installing user approves or rejects a request of the harness that waits: time off, or a timesheet. As with
   * `change`, the add-on has the delivery when this returns, unless it has to wait for work of the add-on.
   */
  async decide(random: InvariantRandom): Promise<string | undefined> {
    const { state, userId } = this.world.clock;
    const timeOff = (
      state.timeOffRequests as { id: string; policyId: string; status: { statusType: string } }[]
    ).find(({ id: request, status }) => request === REQUEST && status.statusType === "PENDING");
    const timesheet = (state.approvals as { id: string; status: { state: string } }[]).find(
      ({ id: request, status }) => request === TIMESHEET && status.state === "PENDING",
    );
    const request = random.pick([timeOff, timesheet].filter((one) => one !== undefined));
    if (!request) return undefined;
    const answer = random.pick(["APPROVED", "REJECTED"]);
    const path =
      request === timeOff
        ? `/time-off/policies/${timeOff.policyId}/requests/${REQUEST}`
        : `/approval-requests/${TIMESHEET}`;
    let over = false;
    this.changes.push(
      this.send(userId, "PATCH", path, request === timeOff ? { status: answer } : { state: answer })
        .catch(() => undefined)
        .then(() => {
          over = true;
        }),
    );
    await until(() => over);
    const now =
      timeOff && request === timeOff ? timeOff.status.statusType : timesheet?.status.state;
    if (now !== answer) return undefined;
    return `${userId} answers ${answer} to the ${request === timeOff ? "time off" : "timesheet"} ${request.id}`;
  }

  /** The deliveries of all these changes came to the add-on. */
  async changed() {
    await Promise.all(this.changes.splice(0));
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
      const { user, start, end, more } = people.work();
      await people.log(start, null, user, more);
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
      await people.act("timeEntries.restore", { timeEntryId: entryId });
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
      const { id: entryId } = await people.recent();
      // The add-on has had its delivery, and it can shorten or delete a new entry.
      const now = people.entry(entryId)?.timeInterval;
      if (!now?.end) throw new NotPossible("the entry has no end now, or it is gone");
      const start = Date.parse(now.start);
      const half = Math.floor((Date.parse(now.end) - start) / 2_000) * 1_000;
      if (half < 1_000) throw new NotPossible("the entry is too short now to split it");
      await people.act("timeEntries.split", { timeEntryId: entryId, at: iso(start + half) });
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
      const { state, userId } = people.world.clock;
      const approvals = usesApprovals(people.facts);
      if (
        approvals &&
        (state.approvals as { owner?: { userId?: string } }[]).some(
          ({ owner }) => owner?.userId === userId,
        )
      )
        throw new NotPossible(
          "the installing user has submitted a week, and the emulator has no recording of a person who moves after that",
        );
      const zone = people.random.pick(["America/New_York", "Asia/Kolkata", "Europe/Belgrade"])!;
      const days = (["MONDAY", "SUNDAY", "SATURDAY"] as const).filter(
        (day) => day !== "SUNDAY" || !approvals,
      );
      people.live(zone, people.random.pick(days)!);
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
        // The job finds the entries when it reads four weeks again.
        if (facts.entries && facts.scheduled) {
          const gone = await people.recent(undefined, 6);
          await people.recent(undefined, 6);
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
    applies: onEntries,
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
  {
    name: "a project loses its client, its task and its members",
    applies: (facts) => facts.entries && facts.projects,
    entry: true,
    async run(people) {
      const { clock } = people.world;
      const { userId } = clock;
      const send = (method: string, path: string, body?: Row) =>
        people.send(userId, method, path, body);
      // The clients of the suite are the ones that its rules are about.
      const clients = clock.state.clients as readonly { id: string; archived?: boolean }[];
      const own = clients.filter((client) => !client.archived && !seeded(client.id));
      const form = { name: `Everyday project ${people.random.int(1e9)}`, isPublic: true };
      const { id: projectId } = await send("POST", "/projects", {
        ...form,
        clientId: people.random.pick(own)?.id ?? CLIENT,
      });
      const { id: taskId } = await send("POST", `/projects/${projectId}/tasks`, { name: "Task" });
      const { start, end } = people.work(userId);
      const first = await people.log(start, end, userId, { projectId, taskId });
      // Without this entry, the add-on has nothing of the project that only a job could correct.
      await send("DELETE", `/time-entries/${first.id}`);
      await send("PUT", `/projects/${projectId}`, { ...form, clientId: "" });
      await send("PUT", `/projects/${projectId}/tasks/${taskId}`, { name: "Task", status: "DONE" });
      await send("DELETE", `/projects/${projectId}/tasks/${taskId}`);
      await send("PATCH", `/projects/${projectId}/memberships`, { memberships: [] });
      const later = people.work(userId);
      await people.log(later.start, later.end, userId, { projectId });
    },
  },
  {
    name: "a new member joins and logs time",
    applies: ({ entries, operations, events }) =>
      entries || [...operations, ...events].some((name) => /^users\.|^USER/.test(name)),
    time: true,
    async run(people) {
      const { world, facts } = people;
      const user = await people.join();
      await world.advance(DAY);
      if (!facts.entries) return;
      const { start, end } = people.work(user);
      await people.log(start, end, user);
    },
  },
  {
    name: "an admin saves the settings without a change",
    applies: ({ settings }) => settings.size > 0,
    async run({ world, settings }) {
      const saved = { settings: [...settings.values()] };
      try {
        await world.clock.sendLifecycle("SETTINGS_UPDATED", saved);
      } catch (error) {
        // Clockify let the add-on wait. The settings are the ones that the add-on has, so nothing got lost.
        if ((error as Error).name !== "TimeoutError") throw error;
      }
    },
  },
  passes("a year passes", (now) =>
    Math.ceil((Date.UTC(now.getUTCFullYear() + 1, 0, 1) - now.getTime()) / DAY),
  ),
  {
    // Two months end in any 70 days, so a job that looks only at the newest finished month loses one. Nobody changes an
    // entry meanwhile: how far back a job reads again is a decision of the add-on.
    name: "the add-on is down for ten weeks",
    applies: ({ scheduled }) => scheduled,
    time: true,
    run: ({ down, world }) => down(() => world.advance(70 * DAY)),
  },
];
