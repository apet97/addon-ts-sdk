import { describe, expect, it } from "vitest";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import {
  component,
  defineAddon,
  forEachRecord,
  job,
  listAll,
  managedSettings,
  number,
  redefineAddon,
  tab,
  teamManagers,
  webhook,
  writeOnce,
  type AddonJobContext,
  type CompiledAddon,
  type WithOutside,
} from "../src/define";
import {
  checkInvariants,
  formatInvariantReport,
  type AddonInvariant,
  type CheckInvariantsOptions,
  type DefaultName,
  type InvariantWorld,
} from "../src/testing";
import { EVERYDAY_STEPS } from "../src/testing/everyday";
import { EVERYDAY_FAULTS } from "../src/testing/everyday-faults";
import { worldWith } from "./bare-world";

const DAY = 86_400_000;
const base = { name: "Everyday", baseUrl: "https://everyday.example", store: "sqlite" } as const;
const ALL_EVENTS = [
  "NEW_TIMER_STARTED",
  "NEW_TIME_ENTRY",
  "TIMER_STOPPED",
  "TIME_ENTRY_UPDATED",
  "TIME_ENTRY_SPLIT",
  "TIME_ENTRY_DELETED",
  "TIME_ENTRY_RESTORED",
] as const;
type EntryEvent = (typeof ALL_EVENTS)[number];

interface Entry {
  readonly id: string;
  readonly userId: string;
  readonly type?: string;
  readonly projectId?: string | null;
  readonly description?: string | null;
  readonly billable?: boolean;
  readonly timeInterval: { readonly start: string; readonly end?: string | null };
}
const recordsOf = <T>(world: InvariantWorld, list: string) => world.clock.state[list] as T[];
const EVERYBODY = { status: "ALL", "include-roles": false } as const;
/** What the add-on stored in one collection, by key. */
const stored = async <T>(world: InvariantWorld, collection: string) =>
  new Map(
    (
      await world.db.run({
        sql: "SELECT item_key, value_json FROM clockify_addon_data WHERE workspace_id = ? AND collection = ?",
        params: [world.workspaceId, collection],
      } as never)
    ).map((row) => [String(row.item_key), JSON.parse(String(row.value_json)) as T]),
  );

const nothing = { name: "nothing happens", run() {} };
/** The records that a run began with, so that a rule looks at the later ones. */
const atStart = new WeakMap<object, Set<string>>();
const setup = (world: InvariantWorld) =>
  void atStart.set(world.clock, new Set(recordsOf<Entry>(world, "entries").map(({ id }) => id)));
const newEntries = (world: InvariantWorld) =>
  recordsOf<Entry>(world, "entries").filter(({ id }) => !atStart.get(world.clock)!.has(id));
const settle = async (world: InvariantWorld) => void (await world.runSchedules());
const anHour = { name: "an hour passes", run: settle };

/** An entry as the add-on keeps it. */
interface Kept {
  readonly start: string;
  readonly seconds: number | null;
  readonly projectId: string | null;
  readonly description: string;
}
const kept = ({ timeInterval: { start, end }, projectId, description }: Entry): Kept => ({
  start: new Date(start).toISOString(),
  seconds: end ? (Date.parse(end) - Date.parse(start)) / 1000 : null,
  projectId: projectId ?? null,
  description: description ?? "",
});
const difference = (world: InvariantWorld, rows: ReadonlyMap<string, Kept>, held: Entry[]) => {
  for (const entry of held) {
    const [is, should] = [rows.get(entry.id), kept(entry)].map((row) => JSON.stringify(row));
    if (is !== should) return `Entry ${entry.id} is ${is}, not ${should}.`;
  }
  const ids = new Set(recordsOf<Entry>(world, "entries").map(({ id }) => id));
  const gone = [...rows.keys()].find((id) => !ids.has(id));
  return gone && `Entry ${gone} is gone in Clockify.`;
};
const sameEntries: AddonInvariant = {
  name: "the add-on has each new entry as Clockify has it",
  async check(world) {
    const held = newEntries(world);
    world.compared(held.length, "an entry that came after the installation");
    return difference(world, await stored<Kept>(world, "entries"), held);
  },
};

interface Heard {
  readonly event: EntryEvent;
  readonly payload: Entry;
  /** The entry as Clockify has it now, or undefined when it is gone. */
  readonly now: Kept | undefined;
  readonly held: Kept | undefined;
  /** The other rows. */
  readonly others: readonly Kept[];
}
/** The parts of a recorder that a wrong one changes. */
interface Recording {
  readonly events?: readonly EntryEvent[];
  /** The row to keep, or undefined for none. */
  readonly keep?: (heard: Heard) => Kept | undefined;
  /** Whether a read that fails says that the entry is gone. */
  readonly gone?: (event: EntryEvent) => boolean;
  /** An hourly job reads the entries of this many days again. */
  readonly again?: number;
}
/** An add-on that keeps each entry that Clockify reports. */
function recorder({
  events = ALL_EVENTS,
  keep = ({ now }) => now,
  gone = (event) => event === "TIME_ENTRY_DELETED",
  again,
}: Recording = {}) {
  const addon = defineAddon({
    ...base,
    key: "recorder",
    webhooks: {
      entries: webhook({
        events: events as readonly [EntryEvent, ...EntryEvent[]],
        uses: ["timeEntries.get"],
        async handler(ctx) {
          const payload = ctx.payload as unknown as Entry;
          const event = ctx.event as EntryEvent;
          const now = await ctx.clockify.timeEntries.get({ timeEntryId: payload.id }).then(
            (entry) => kept(entry as unknown as Entry),
            (error: unknown) => {
              if (!gone(event)) throw error;
              return undefined;
            },
          );
          const { items } = await ctx.storage.list<Kept>("entries");
          const row = keep({
            event,
            payload,
            now,
            held: items.find(({ key }) => key === payload.id)?.value,
            others: items.filter(({ key }) => key !== payload.id).map(({ value }) => value),
          });
          if (row) await ctx.storage.put("entries", payload.id, { ...row });
          else await ctx.storage.delete("entries", payload.id);
        },
      }),
    },
  });
  if (again === undefined) return addon;
  return redefineAddon(addon, {
    jobs: {
      again: job({
        every: "hour",
        concurrency: "one-per-workspace",
        uses: ["users.list", "timeEntries.listForUser"],
        async run(ctx) {
          const since = ctx.now() - again * DAY;
          const users = await listAll(ctx.clockify.users.list, EVERYBODY);
          const found = new Map<string, Kept>();
          await forEachRecord(users, async ({ id: userId }) => {
            const entries = await listAll(ctx.clockify.timeEntries.listForUser, { userId });
            for (const entry of entries as unknown as Entry[]) found.set(entry.id, kept(entry));
          });
          const { items } = await ctx.storage.list<Kept>("entries");
          for (const { key, value } of items)
            if (Date.parse(value.start) >= since && !found.has(key))
              await ctx.storage.delete("entries", key);
          for (const [id, row] of found)
            if (Date.parse(row.start) >= since) await ctx.storage.put("entries", id, { ...row });
        },
      }),
    },
  });
}
const without = (...missing: EntryEvent[]) =>
  recorder({ events: ALL_EVENTS.filter((event) => !missing.includes(event)) });
/** The rule holds after the deliveries alone. */
const byDeliveries = { setup, invariants: [sameEntries], steps: [nothing] };
/** The rule holds when the job has run. */
const byTheJob = { setup, invariants: [], settled: [sameEntries], steps: [nothing], settle };

/** An add-on that counts new entries, with one number or with one row for each entry. */
const tally = (how: "adds one" | "keeps each") =>
  defineAddon({
    ...base,
    key: "tally",
    webhooks: {
      entries: webhook({
        events: ["NEW_TIME_ENTRY"],
        uses: ["timeEntries.get"],
        async handler(ctx) {
          const { id } = ctx.payload as unknown as Entry;
          const sum = (await ctx.storage.get<number>("sum", "entries"))?.value ?? 0;
          await ctx.clockify.timeEntries.get({ timeEntryId: id });
          if (how === "adds one") await ctx.storage.put("sum", "entries", sum + 1);
          else await ctx.storage.put("counted", id, true);
        },
      }),
    },
  });
const tallied = {
  setup,
  invariants: [
    {
      name: "the add-on counts each new entry once",
      async check(world: InvariantWorld) {
        const { length } = newEntries(world);
        world.compared(length, "an entry that came after the installation");
        const sum = (await stored<number>(world, "sum")).get("entries") ?? 0;
        const count = sum + (await stored<boolean>(world, "counted")).size;
        if (count !== length) return `The add-on counted ${count} of ${length} entries.`;
        return undefined;
      },
    },
  ],
  steps: [nothing],
};

interface Person {
  readonly id: string;
  readonly name: string;
  readonly roles?:
    | readonly { readonly role?: string; readonly entities?: readonly { readonly id: string }[] }[]
    | null;
}
/** A finished piece of work, as the books show it. */
interface Work {
  readonly person: string;
  readonly project: string | null;
  readonly seconds: number;
}
/** The parts of the books that a wrong add-on changes. */
interface Reading {
  readonly status?: "ALL" | "ACTIVE";
  readonly role?: (person: Person) => string;
  readonly projects?: { readonly archived?: boolean };
  readonly seconds?: (entry: Entry, now: number) => number | undefined;
}
const worked = ({ type, timeInterval: { start, end } }: Entry) =>
  type === "BREAK" || !end ? undefined : (Date.parse(end) - Date.parse(start)) / 1000;
const roleOf = ({ roles }: Person) => roles?.at(0)?.role ?? "MEMBER";
/** An add-on whose hourly job books each finished piece of work, and the role of each person. */
const books = ({ status = "ALL", role = roleOf, projects = {}, seconds = worked }: Reading = {}) =>
  defineAddon({
    ...base,
    key: "books",
    jobs: {
      read: job({
        every: "hour",
        concurrency: "one-per-workspace",
        uses: ["users.list", "projects.list", "timeEntries.listForUser"],
        async run(ctx) {
          const { clockify, storage } = ctx;
          const names = new Map(
            (await listAll(clockify.projects.list, projects)).map(({ id, name }) => [id, name]),
          );
          const people = (await listAll(clockify.users.list, {
            status,
            "include-roles": true,
          })) as unknown as Person[];
          await forEachRecord(people, async (person) => {
            await storage.put("roles", person.id, role(person));
            const entries = await listAll(clockify.timeEntries.listForUser, { userId: person.id });
            for (const entry of entries as unknown as Entry[]) {
              const time = seconds(entry, ctx.now());
              if (time === undefined) continue;
              const project = names.get(entry.projectId ?? "") ?? null;
              await storage.put("work", entry.id, { person: person.name, project, seconds: time });
            }
          });
        },
      }),
    },
  });
const booked = {
  invariants: [],
  settled: [
    {
      name: "the books have each finished piece of work as Clockify has it",
      async check(world: InvariantWorld) {
        const work = await stored<Work>(world, "work");
        const people = new Map(recordsOf<Person>(world, "users").map((user) => [user.id, user]));
        const projects = new Map(
          recordsOf<Person>(world, "projects").map(({ id, name }) => [id, name]),
        );
        const done = recordsOf<Entry>(world, "entries").filter((entry) => worked(entry));
        world.compared(done.length, "a finished piece of work");
        for (const entry of done) {
          const row = work.get(entry.id);
          const should = {
            person: people.get(entry.userId)!.name,
            project: projects.get(entry.projectId ?? "") ?? null,
            seconds: worked(entry),
          };
          if (JSON.stringify(row) !== JSON.stringify(should))
            return `Entry ${entry.id} is ${JSON.stringify(row)}, not ${JSON.stringify(should)}.`;
          work.delete(entry.id);
        }
        const [more] = work.keys();
        return more && `Entry ${more} is no finished piece of work.`;
      },
    },
    {
      name: "the books have the role of each person",
      async check(world: InvariantWorld) {
        const roles = await stored<string>(world, "roles");
        const people = recordsOf<Person>(world, "users");
        world.compared(people.length, "a person");
        const wrong = people.find((person) => roles.get(person.id) !== roleOf(person));
        return wrong && `${wrong.name} is ${roles.get(wrong.id)}, not ${roleOf(wrong)}.`;
      },
    },
  ],
  steps: [nothing],
  settle,
};

/** An add-on whose hourly job keeps who manages each person. */
const teams = (bug?: "everybody") =>
  defineAddon({
    ...base,
    key: "teams",
    jobs: {
      read: job({
        every: "hour",
        concurrency: "one-per-workspace",
        uses: ["users.list", "users.findUserTeamManagers"],
        async run(ctx) {
          const managersOf = await teamManagers(ctx.clockify);
          const people = (await listAll(ctx.clockify.users.list, {
            status: "ACTIVE",
            "include-roles": true,
          })) as unknown as Person[];
          const all = people.filter((person) => roleOf(person) === "TEAM_MANAGER");
          await forEachRecord(people, async ({ id }) => {
            const { people: found, standIn } = await managersOf(id);
            const managers = bug ? all : standIn ? [] : found;
            await ctx.storage.put(
              "managers",
              id,
              managers.map((manager) => manager.id),
            );
          });
        },
      }),
    },
  });
const managed = {
  invariants: [],
  settled: [
    {
      name: "the add-on has the managers of each person",
      async check(world: InvariantWorld) {
        const managers = await stored<string[]>(world, "managers");
        const ids = [...managers.keys()];
        const people = recordsOf<Person>(world, "users");
        const leads = ({ roles }: Person, id: string) =>
          roles?.some(
            ({ role, entities }) =>
              role === "TEAM_MANAGER" && entities?.some((member) => member.id === id),
          );
        const should = (id: string) =>
          String(people.filter((person) => leads(person, id)).map((person) => person.id));
        world.compared(ids.filter(should).length, "a person with a team manager");
        const wrong = ids.find((id) => String(managers.get(id)) !== should(id));
        return wrong && `${wrong} has ${String(managers.get(wrong))}, not ${should(wrong)}.`;
      },
    },
  ],
  steps: [nothing],
  settle,
};

/** What an hourly job keeps about a period: the number of entries that it read, and a value. */
interface Sum {
  readonly read: number;
  readonly value: number | string;
}
type Sums = (entries: readonly Entry[], now: number, held: Sum | undefined) => Sum["value"];
const since = (entries: readonly Entry[], from: number) =>
  entries.filter(({ timeInterval }) => Date.parse(timeInterval.start) >= from).length;
const month = (now: number, later = 0) => {
  const at = new Date(now);
  return Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + later, 1);
};
const summary = (sums: Sums, each: typeof forEachRecord = forEachRecord, keeps?: "each person") =>
  defineAddon({
    ...base,
    key: "summary",
    jobs: {
      sum: job({
        every: "hour",
        concurrency: "one-per-workspace",
        uses: ["users.list", "timeEntries.listForUser"],
        async run(ctx) {
          const users = await listAll(ctx.clockify.users.list, EVERYBODY);
          const entries: Entry[] = [];
          await each(users, async ({ id: userId }) => {
            const own = await listAll(ctx.clockify.timeEntries.listForUser, { userId });
            entries.push(...(own as unknown as Entry[]));
            if (keeps) await ctx.storage.put("people", userId, own.length);
          });
          const held = (await ctx.storage.get<Sum>("sums", "now"))?.value;
          const value = sums(entries, ctx.now(), held);
          await ctx.storage.put("sums", "now", { read: entries.length, value });
        },
      }),
    },
  });
/** A loop that ends at the first error. */
const untilOneFails: typeof forEachRecord = async (records, work) => {
  let index = 0;
  for await (const record of records) await work(record, index++);
};
const summed = (right: Sums) => ({
  invariants: [],
  settled: [
    {
      name: "the number of the period is right",
      async check(world: InvariantWorld) {
        const entries = recordsOf<Entry>(world, "entries");
        world.compared(entries.length, "an entry");
        const [is, should] = [
          (await stored<Sum>(world, "sums")).get("now")?.value,
          right(entries, world.now(), undefined),
        ];
        if (is !== should) return `It is ${is}, not ${should}.`;
        return undefined;
      },
    },
  ],
  steps: [anHour],
  settle,
});

/** An add-on that judges each finished month once. It begins with the last one before its first run. */
const monthly = (judges: "the newest month" | "each month") =>
  defineAddon({
    ...base,
    key: "monthly",
    jobs: {
      judge: job({
        every: "hour",
        concurrency: "one-per-workspace",
        async run(ctx) {
          const newest = month(ctx.now(), -1);
          const next = (await ctx.storage.get<number>("next", "month"))?.value;
          let at = judges === "each month" ? (next ?? newest) : newest;
          for (; at <= newest; at = month(at, 1)) {
            await ctx.storage.put("months", new Date(at).toISOString().slice(0, 7), "judged");
            await ctx.storage.put("next", "month", month(at, 1));
          }
        },
      }),
    },
  });
const judged = {
  invariants: [],
  settled: [
    {
      name: "each finished month is judged",
      async check(world: InvariantWorld) {
        const months = [...(await stored<string>(world, "months")).keys()].sort();
        world.compared(months.length, "a month");
        for (let at = Date.parse(`${months[0]}-01`); at < month(world.now()); at = month(at, 1)) {
          const name = new Date(at).toISOString().slice(0, 7);
          if (!months.includes(name)) return `Nobody judged ${name}.`;
        }
        return undefined;
      },
    },
  ],
  steps: [anHour],
  settle,
};

const dayOf = (now: number) => new Date(now).toISOString().slice(0, 10);
/** An add-on whose job counts all entries once a day. */
const daily = (marks: "before the reading" | "after the reading") =>
  defineAddon({
    ...base,
    key: "daily",
    jobs: {
      count: job({
        every: "hour",
        concurrency: "one-per-workspace",
        uses: ["users.list", "timeEntries.listForUser"],
        async run(ctx) {
          const day = dayOf(ctx.now());
          if (await ctx.storage.get("days", day)) return;
          if (marks === "before the reading") await ctx.storage.put("days", day, "begun");
          const users = await listAll(ctx.clockify.users.list, EVERYBODY);
          let count = 0;
          await forEachRecord(users, async ({ id: userId }) => {
            count += (await listAll(ctx.clockify.timeEntries.listForUser, { userId })).length;
          });
          await ctx.storage.put("days", day, count);
        },
      }),
    },
  });
const counted = {
  invariants: [],
  settled: [
    {
      name: "the add-on has a number for today",
      async check(world: InvariantWorld) {
        world.compared(1, "a day");
        const value = (await stored<unknown>(world, "days")).get(dayOf(world.now()));
        if (typeof value !== "number") return `Today has ${JSON.stringify(value)}.`;
        return undefined;
      },
    },
  ],
  steps: [nothing],
  settle,
};

/**
 * An add-on whose hourly job remembers when it first saw each entry. It reads pages of one entry. Before it forgets an
 * entry it can look again, and a wrong one takes a look that fails for an empty one.
 */
const follower = (looksAgain?: "and waits for an answer" | "and takes no answer for no entry") =>
  defineAddon({
    ...base,
    key: "follower",
    jobs: {
      look: job({
        every: "hour",
        concurrency: "one-per-workspace",
        uses: ["users.list", "timeEntries.listForUser"],
        async run(ctx) {
          const users = await listAll(ctx.clockify.users.list, EVERYBODY);
          const read = async () => {
            const seen = new Set<string>();
            await forEachRecord(users, async ({ id: userId }) => {
              for (let page = 1, rows = 1; rows; page++) {
                const request = { userId, page, "page-size": 1 };
                const entries = await ctx.clockify.timeEntries.listForUser(request);
                rows = entries.length;
                for (const { id } of entries) seen.add(id);
              }
            });
            return seen;
          };
          const seen = await read();
          const again =
            looksAgain === "and waits for an answer"
              ? await read()
              : looksAgain
                ? await read().catch(() => new Set<string>())
                : seen;
          const { items } = await ctx.storage.list<number>("since");
          const known = new Set(items.map(({ key }) => key));
          for (const id of seen) if (!known.has(id)) await ctx.storage.put("since", id, ctx.now());
          for (const id of known)
            if (!seen.has(id) && !again.has(id)) await ctx.storage.delete("since", id);
        },
      }),
    },
  });
const firstSeen = new WeakMap<object, Map<string, number>>();
const followed = {
  invariants: [
    {
      name: "the add-on keeps the time when it first saw an entry",
      async check(world: InvariantWorld) {
        const first = firstSeen.get(world.clock) ?? new Map<string, number>();
        firstSeen.set(world.clock, first);
        const since = await stored<number>(world, "since");
        const entries = recordsOf<Entry>(world, "entries");
        world.compared(entries.length, "an entry");
        for (const { id } of entries) {
          const at = since.get(id);
          if (first.has(id) && first.get(id) !== at)
            return `Entry ${id} was seen first at ${first.get(id)}, not at ${at}.`;
          if (at !== undefined) first.set(id, at);
        }
        return undefined;
      },
    },
  ],
  steps: [anHour],
  settle,
};

type MarkerBug =
  | "counts a refused write"
  | "gives up at a rate limit"
  | "sends what it read before the wait"
  | "sends it again after a lost answer"
  | "sends what the delivery says";
/** An add-on that makes each new entry billable, and keeps which ones it changed. */
const marker = (bug?: MarkerBug) =>
  defineAddon({
    ...base,
    key: "marker",
    webhooks: {
      entries: webhook({
        events: ["NEW_TIME_ENTRY"],
        uses: ["timeEntries.get", "timeEntries.update"],
        async handler(ctx) {
          const { id: timeEntryId, description } = ctx.payload as unknown as Entry;
          await ctx.storage.put("texts", description || "none", true);
          if (await ctx.storage.get("marked", timeEntryId)) return;
          const read = async () => {
            const entry = await ctx.clockify.timeEntries.get({ timeEntryId });
            return bug === "sends what the delivery says" ? { ...entry, description } : entry;
          };
          const write = (entry: Awaited<ReturnType<typeof read>>) =>
            ctx.clockify.timeEntries.update({
              timeEntryId,
              body: timeEntryUpdate.body(entry as never, { billable: true }),
            } as never);
          const entry = await read();
          const { status } =
            bug === "gives up at a rate limit"
              ? await write(entry).then(
                  () => ({ status: "applied" }),
                  () => ({ status: "refused" }),
                )
              : bug === "sends what it read before the wait"
                ? await writeOnce(() => write(entry))
                : bug === "sends it again after a lost answer"
                  ? await writeOnce(() => write(entry).catch(() => write(entry)))
                  : await writeOnce(write, { read });
          if (status === "applied" || bug === "counts a refused write")
            await ctx.storage.put("marked", timeEntryId, true);
        },
      }),
    },
  });
const marked = {
  setting: { plan: "PRO" },
  invariants: [
    {
      name: "each entry that the add-on counts as billable is billable",
      async check(world: InvariantWorld) {
        const ids = await stored<boolean>(world, "marked");
        const entries = recordsOf<Entry>(world, "entries").filter(({ id }) => ids.has(id));
        world.compared(entries.length, "an entry that the add-on changed");
        const wrong = entries.find(({ billable }) => !billable);
        return wrong && `Entry ${wrong.id} is not billable.`;
      },
    },
  ],
  steps: [nothing],
};

const old = new WeakMap<object, Set<string>>();
const billed = {
  setting: { plan: "PRO" },
  setup: (world: InvariantWorld) =>
    void old.set(world.clock, new Set(recordsOf<Entry>(world, "entries").map(({ id }) => id))),
  invariants: [
    {
      name: "each new entry is billable",
      check(world: InvariantWorld) {
        const ids = old.get(world.clock)!;
        const made = recordsOf<Entry>(world, "entries").filter(({ id }) => !ids.has(id));
        world.compared(made.length, "an entry that a person logged after the installation");
        const wrong = made.find(({ billable }) => !billable);
        return wrong && `Entry ${wrong.id} is not billable.`;
      },
    },
  ],
  steps: [nothing],
};

/** An add-on whose page shows the time zone of the user who installed it. */
const zoned = (reads: "once" | "each time") =>
  defineAddon({
    ...base,
    key: "zoned",
    components: {
      day: component.sidebar({
        label: "Day",
        uses: ["users.getCurrentUser"],
        async handler(ctx) {
          const held = await ctx.storage.get<string>("zone", "user");
          const zone =
            (reads === "once" && held?.value) ||
            (await ctx.clockify.users.getCurrentUser()).settings!.timeZone!;
          await ctx.storage.put("zone", "user", zone);
          return new Response(`<p>${zone}</p>`, { headers: { "content-type": "text/html" } });
        },
      }),
    },
  });
const inTheZone = {
  invariants: [
    {
      name: "the page shows the time zone of the user",
      async check(world: InvariantWorld) {
        const page = await (await world.clock.sendComponent("/components/day")).text();
        world.compared(1, "a page");
        const { timeZone } = world.setting;
        if (!page.includes(timeZone)) return `The page shows ${page}, not ${timeZone}.`;
        return undefined;
      },
    },
  ],
  steps: [nothing],
};

/** An add-on that keeps the rate of each project that changes. */
const rates = (bug?: "takes 0 for no rate") =>
  defineAddon({
    ...base,
    key: "rates",
    webhooks: {
      projects: webhook({
        events: ["PROJECT_UPDATED"],
        uses: ["projects.get"],
        async handler(ctx) {
          const { id: projectId } = ctx.payload as unknown as { id: string };
          const { hourlyRate } = await ctx.clockify.projects.get({ projectId });
          const amount = hourlyRate?.amount;
          if (amount === undefined || (bug && !amount)) return;
          await ctx.storage.put("rates", projectId, amount);
        },
      }),
    },
  });
const priced = {
  invariants: [
    {
      name: "the add-on has the rate of each project that changed",
      async check(world: InvariantWorld) {
        const amounts = await stored<number>(world, "rates");
        world.compared(amounts.size, "a project whose rate changed");
        for (const project of recordsOf<{ id: string; hourlyRate?: { amount: number } }>(
          world,
          "projects",
        )) {
          const [is, should] = [amounts.get(project.id), project.hourlyRate?.amount];
          if (is !== undefined && is !== should)
            return `The rate of ${project.id} is ${is}, not ${should}.`;
        }
        return undefined;
      },
    },
  ],
  steps: [nothing],
};

/** An add-on that keeps the client of each new entry. */
const clients = (reads: "once" | "each time") =>
  defineAddon({
    ...base,
    key: "clients",
    webhooks: {
      entries: webhook({
        events: ["NEW_TIME_ENTRY"],
        uses: ["projects.get"],
        async handler(ctx) {
          const { id, projectId } = ctx.payload as unknown as Entry;
          if (!projectId) return;
          const held = await ctx.storage.get<string>("projects", projectId);
          const client =
            (reads === "once" && held?.value) ||
            (await ctx.clockify.projects.get({ projectId })).clientId ||
            "none";
          await ctx.storage.put("projects", projectId, client);
          await ctx.storage.put("clients", id, client);
        },
      }),
    },
  });
const withClients = {
  setup,
  invariants: [
    {
      name: "the add-on has the client of each new entry",
      async check(world: InvariantWorld) {
        const held = await stored<string>(world, "clients");
        const projects = new Map(
          recordsOf<{ id: string; clientId?: string | null }>(world, "projects").map((project) => [
            project.id,
            project.clientId || "none",
          ]),
        );
        const entries = newEntries(world).filter(({ projectId }) => projectId);
        world.compared(entries.length, "a new entry on a project");
        for (const { id, projectId } of entries) {
          const [is, should] = [held.get(id), projects.get(projectId!)];
          if (is !== should) return `Entry ${id} is for ${is}, not for ${should}.`;
        }
        return undefined;
      },
    },
  ],
  steps: [nothing],
};

/** An add-on whose hourly job counts the entries of each person. */
const team = (reads: "once" | "each time") =>
  defineAddon({
    ...base,
    key: "team",
    jobs: {
      count: job({
        every: "hour",
        concurrency: "one-per-workspace",
        uses: ["users.list", "timeEntries.listForUser"],
        async run(ctx) {
          const held = (await ctx.storage.get<string[]>("people", "ids"))?.value;
          const ids =
            (reads === "once" && held) ||
            (await listAll(ctx.clockify.users.list, EVERYBODY)).map(({ id }) => id);
          await ctx.storage.put("people", "ids", ids);
          let value = 0;
          await forEachRecord(ids, async (userId) => {
            value += (await listAll(ctx.clockify.timeEntries.listForUser, { userId })).length;
          });
          await ctx.storage.put("sums", "now", { read: value, value });
        },
      }),
    },
  });

const outside = {
  chat: {
    address: { url: "https://chat.example.com/api" },
    sends: ["the length of each entry"],
  },
} as const;
interface Told {
  readonly seconds: number | null;
  readonly times: number;
}
/** An add-on that keeps each entry, and whose hourly job tells a service how long each one is, again when that changes. */
const reporter = (bug?: "keeps what is true after the message") =>
  redefineAddon(recorder(), {
    outside,
    delivery: { lostAnswer: "send-again" },
    jobs: {
      tell: job({
        every: "hour",
        concurrency: "one-per-workspace",
        async run(ctx) {
          const { deliver } = ctx as unknown as WithOutside<AddonJobContext, typeof outside>;
          const lengths = async () =>
            new Map(
              (await ctx.storage.list<Kept>("entries")).items.map(({ key, value }) => [
                key,
                value.seconds,
              ]),
            );
          for (const [id, seconds] of await lengths()) {
            const told = (await ctx.storage.get<Told>("told", id))?.value;
            if (told?.seconds === seconds) continue;
            const times = (told?.times ?? 0) + 1;
            const { status } = await deliver("chat", {
              id: `${id}-${times}`,
              to: "lengths",
              body: { id, seconds },
            });
            if (status !== "delivered") continue;
            const now = bug ? ((await lengths()).get(id) ?? seconds) : seconds;
            await ctx.storage.put("told", id, { seconds: now, times });
          }
        },
      }),
    },
  });
const reported = {
  setup,
  invariants: [],
  settled: [
    {
      name: "the service knows how long each new entry is",
      check(world: InvariantWorld) {
        const last = new Map(
          world.outside.calls
            .map(({ body }) => JSON.parse(body) as { id: string; seconds: number | null })
            .map(({ id, seconds }) => [id, seconds]),
        );
        const entries = newEntries(world);
        world.compared(entries.length, "an entry that came after the installation");
        for (const entry of entries) {
          const [is, should] = [last.get(entry.id), kept(entry).seconds];
          if (is !== should) return `The service has ${is} s for ${entry.id}, not ${should}.`;
        }
        return undefined;
      },
    },
  ],
  steps: [anHour],
  settle,
  faultRate: 1,
  // The job runs again after a default step.
  length: 6,
};

interface RequestLists {
  readonly timeOff: {
    list(request: object): Promise<{ requests: { id: string; status: { statusType: string } }[] }>;
  };
  readonly approvals: {
    list(
      request: object,
    ): Promise<{ approvalRequest: { id: string; status: { state: string } } }[]>;
  };
}
/** An add-on whose hourly job tells a service how each request stands, again when that changes. */
const answers = (kind: "time off" | "timesheet", bug?: "keeps what is true after the message") => {
  const read = async (ctx: AddonJobContext) => {
    const { timeOff, approvals } = ctx.clockify as unknown as RequestLists;
    if (kind === "time off") {
      const { requests } = await timeOff.list({ statuses: ["ALL"], page: 1, pageSize: 200 });
      return new Map(requests.map(({ id, status }) => [id, status.statusType]));
    }
    // No recording lists the rejected ones.
    const lists = ["PENDING", "APPROVED"].map((status) =>
      approvals.list({ status, page: 1, "page-size": 200 }),
    );
    return new Map(
      (await Promise.all(lists))
        .flat()
        .map(({ approvalRequest: { id, status } }) => [id, status.state]),
    );
  };
  return defineAddon({
    ...base,
    key: "answers",
    minimalSubscriptionPlan: "ENTERPRISE",
    outside: { chat: { ...outside.chat, sends: ["the state of each request"] } },
    delivery: { lostAnswer: "send-again" },
    webhooks: {
      decided: webhook({
        events: [
          kind === "time off" ? "TIME_OFF_REQUEST_APPROVED" : "APPROVAL_REQUEST_STATUS_UPDATED",
        ],
        // The hourly job reads each request again.
        handler() {},
      }),
    },
    jobs: {
      tell: job({
        every: "hour",
        concurrency: "one-per-workspace",
        uses: [kind === "time off" ? "timeOff.list" : "approvals.list"],
        async run(ctx) {
          const { deliver } = ctx as unknown as WithOutside<AddonJobContext, typeof outside>;
          const all = ctx as unknown as AddonJobContext;
          for (const [id, state] of await read(all)) {
            const told = (await ctx.storage.get<{ state: string; times: number }>("told", id))
              ?.value;
            if (told?.state === state) continue;
            const times = (told?.times ?? 0) + 1;
            const body = { id, state };
            const sent = await deliver("chat", { id: `${id}-${times}`, to: "requests", body });
            if (sent.status !== "delivered") continue;
            const now = bug ? ((await read(all)).get(id) ?? state) : state;
            await ctx.storage.put("told", id, { state: now, times });
          }
        },
      }),
    },
  } as never) as CompiledAddon;
};
const answered = (list: "timeOffRequests" | "approvals") => ({
  // The emulator lists a timesheet only when each entry of its week has a project.
  setup: (world: InvariantWorld) => void (recordsOf<Entry>(world, "entries").length = 0),
  invariants: [],
  settled: [
    {
      name: "the service knows how each request stands",
      check(world: InvariantWorld) {
        const last = new Map(
          world.outside.calls
            .map(({ body }) => JSON.parse(body) as { id: string; state: string })
            .map(({ id, state }) => [id, state]),
        );
        const requests = recordsOf<{ id: string; status: { state?: string; statusType?: string } }>(
          world,
          list,
        );
        world.compared(requests.length, "a request");
        for (const { id, status } of requests) {
          const should = status.statusType ?? status.state;
          if (status.state === "REJECTED") continue;
          if (last.get(id) !== should)
            return `The service has ${last.get(id)} for ${id}, not ${should}.`;
        }
        return undefined;
      },
    },
  ],
  steps: [anHour],
  settle,
  faultRate: 1,
});

const WORKWEEK = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY"];
const weekdayOf = (day: string) =>
  new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: "UTC" })
    .format(new Date(day))
    .toUpperCase();
/** An add-on that reminds everybody once on each day on which they work. */
const reminder = (days: "Monday to Friday" | "the person's own days") =>
  defineAddon({
    ...base,
    key: "reminder",
    outside: { chat: { ...outside.chat, sends: ["the ID of each person"] } },
    delivery: { lostAnswer: "send-again" },
    jobs: {
      remind: job({
        every: "hour",
        concurrency: "one-per-workspace",
        uses: [
          "users.list",
          ...(days === "Monday to Friday" ? [] : (["memberProfiles.get"] as const)),
        ],
        async run(ctx) {
          const { deliver } = ctx as unknown as WithOutside<AddonJobContext, typeof outside>;
          const day = new Date(ctx.now()).toISOString().slice(0, 10);
          const people = await listAll(ctx.clockify.users.list, {
            status: "ACTIVE",
            "include-roles": false,
          });
          await forEachRecord(people, async ({ id }) => {
            const own =
              days === "Monday to Friday"
                ? WORKWEEK
                : (await ctx.clockify.memberProfiles.get({ userId: id })).workingDays;
            if (!(own ?? WORKWEEK).includes(weekdayOf(day))) return;
            await deliver("chat", { id: `${day}-${id}`, to: "reminders", body: { day, id } });
          });
        },
      }),
    },
  } as never) as CompiledAddon;
const reminded = {
  invariants: [
    {
      name: "nobody is reminded on a free day",
      check(world: InvariantWorld) {
        const own = new Map(
          recordsOf<{ id: string; workingDays?: string[] }>(world, "memberProfiles").map(
            ({ id, workingDays }) => [id, workingDays],
          ),
        );
        world.compared(world.outside.calls.length, "a reminder");
        for (const { body } of world.outside.calls) {
          const { day, id } = JSON.parse(body) as { day: string; id: string };
          if (!(own.get(id) ?? WORKWEEK).includes(weekdayOf(day)))
            return `${id} was reminded on ${day}, a ${weekdayOf(day)}.`;
        }
        return undefined;
      },
    },
  ],
  steps: [
    {
      name: "a day passes",
      async run(world: InvariantWorld) {
        await world.clock.advance(DAY);
        await settle(world);
      },
    },
  ],
  settle,
  length: 5,
};

const limits = managedSettings({
  tabs: {
    limits: tab({
      name: "Limits",
      settings: { minimum: number({ name: "Minimum minutes", value: 15 }) },
    }),
  },
});
/** An add-on that lists the entries that are shorter than its setting says. */
const short = (bug?: "takes the limit itself for too short") =>
  defineAddon({
    ...base,
    key: "short",
    settings: limits,
    webhooks: {
      entries: {
        events: ["NEW_TIME_ENTRY"],
        async handler(ctx) {
          const entry = ctx.payload as unknown as Entry;
          const minutes = kept(entry).seconds! / 60;
          const { minimum } = ctx.settings;
          if (bug ? minutes <= minimum : minutes < minimum)
            await ctx.storage.put("short", entry.id, true);
        },
      },
    },
  });
/** An add-on that keeps a row for each change of its setting. */
const history = (bug?: "takes each save for a change") =>
  defineAddon({
    ...base,
    key: "history",
    settings: limits,
    async onSettingsUpdated(ctx) {
      const { minimum } = ctx.settings;
      const { items } = await ctx.storage.list<number>("minimum");
      if (!bug && minimum === (items.at(-1)?.value ?? 15)) return;
      await ctx.storage.put("minimum", String(items.length), minimum);
    },
  });
const unchanged = {
  invariants: [
    {
      name: "the history has a row only for a change",
      async check(world: InvariantWorld) {
        const { size } = await stored<number>(world, "minimum");
        world.compared(1, "a history");
        return size ? `The history has ${size} rows, and nobody changed the setting.` : undefined;
      },
    },
  ],
  steps: [nothing],
};
const listed = {
  setup,
  invariants: [
    {
      name: "the list has the entries that are shorter than 15 minutes",
      async check(world: InvariantWorld) {
        const list = await stored<boolean>(world, "short");
        const entries = newEntries(world);
        world.compared(entries.length, "a new entry");
        const wrong = entries.find(
          (entry) => list.has(entry.id) !== kept(entry).seconds! < 15 * 60,
        );
        return wrong && `Entry ${wrong.id} has ${kept(wrong).seconds} seconds.`;
      },
    },
  ],
  steps: [nothing],
};

interface Case {
  readonly bug: string;
  /** The default that shows the bug, and what it needs beside it. */
  readonly world: readonly [DefaultName, ...DefaultName[]];
  readonly wrong: CompiledAddon;
  readonly right: CompiledAddon;
  readonly suite: Omit<CheckInvariantsOptions, "addon">;
}
const RECORDS = "the ordinary records of a workspace";
const AN_ENTRY = "a person logs an entry";
const A_MOVE = "a person moves an entry to another project and day";
const wrongTimer = { events: ALL_EVENTS.filter((event) => event !== "TIMER_STOPPED") };
const outOfOrder = recorder({
  keep: ({ event, payload }) => (event === "TIME_ENTRY_DELETED" ? undefined : kept(payload)),
});

const CASES: readonly Case[] = [
  {
    bug: "hears of no stopped timer",
    world: ["a person starts a timer and stops it"],
    wrong: recorder(wrongTimer),
    right: recorder(),
    suite: byDeliveries,
  },
  {
    bug: "never takes an entry back that it saw deleted",
    world: ["a person deletes an entry and restores it"],
    wrong: recorder({
      // A row without a start stands for a deleted entry.
      keep: ({ now, held }) => (held?.start === "" ? held : (now ?? { ...held!, start: "" })),
    }),
    right: recorder(),
    suite: byDeliveries,
  },
  {
    bug: "hears of no new entry",
    world: [AN_ENTRY],
    wrong: without("NEW_TIME_ENTRY"),
    right: recorder(),
    suite: byDeliveries,
  },
  {
    bug: "keeps the length of an entry that was split",
    world: ["a person splits an entry"],
    wrong: without("TIME_ENTRY_UPDATED", "TIME_ENTRY_SPLIT"),
    right: recorder(),
    suite: byDeliveries,
  },
  {
    bug: "drops an entry without time, and then changes only the entries that it has",
    world: ["a person edits an entry to nothing and back"],
    wrong: recorder({
      keep: ({ event, now, held }) =>
        now?.seconds === 0 || (event === "TIME_ENTRY_UPDATED" && !held) ? undefined : now,
    }),
    right: recorder(),
    suite: byDeliveries,
  },
  {
    bug: "takes a copy of an entry for a second delivery",
    world: ["a person duplicates an entry"],
    wrong: recorder({
      keep: ({ now, others }) =>
        others.some((row) => JSON.stringify(row) === JSON.stringify(now)) ? undefined : now,
    }),
    right: recorder(),
    suite: byDeliveries,
  },
  {
    bug: "keeps the project of the first delivery",
    world: [A_MOVE, RECORDS],
    wrong: recorder({
      keep: ({ now, held }) => now && { ...now, projectId: held ? held.projectId : now.projectId },
    }),
    right: recorder(),
    suite: byDeliveries,
  },
  {
    bug: "subtracts the times of the day",
    world: ["a person logs an entry over midnight"],
    wrong: recorder({
      keep: ({ now, payload: { timeInterval } }) =>
        now && {
          ...now,
          seconds:
            (Date.parse(timeInterval.end!) % DAY) / 1000 - (Date.parse(now.start) % DAY) / 1000,
        },
    }),
    right: recorder(),
    suite: byDeliveries,
  },
  {
    bug: "keeps the time zone of its first page",
    world: ["the installing user changes the time zone and the week start"],
    wrong: zoned("once"),
    right: zoned("each time"),
    suite: inTheZone,
  },
  {
    bug: "takes a rate of 0 for no rate",
    world: ["an admin sets a project's rate to 0 or back", RECORDS],
    wrong: rates("takes 0 for no rate"),
    right: rates(),
    suite: priced,
  },
  {
    bug: "never takes an entry out of the last seven days",
    world: ["a week passes", RECORDS],
    wrong: summary((entries, now, held) =>
      Math.max(since(entries, now - 7 * DAY), Number(held?.value ?? 0)),
    ),
    right: summary((entries, now) => since(entries, now - 7 * DAY)),
    suite: summed((entries, now) => since(entries, now - 7 * DAY)),
  },
  {
    bug: "counts the month again only when an entry is new",
    world: ["a month passes", RECORDS],
    wrong: summary((entries, now, held) =>
      held?.read === entries.length ? held.value : since(entries, month(now)),
    ),
    right: summary((entries, now) => since(entries, month(now))),
    suite: summed((entries, now) => since(entries, month(now))),
  },
  {
    bug: "looks for the month before January in the same year",
    world: ["a year passes", RECORDS],
    wrong: summary((_, now) => `${new Date(now).getUTCFullYear()}-${new Date(now).getUTCMonth()}`),
    right: summary((_, now) => {
      const before = new Date(month(now, -1));
      return `${before.getUTCFullYear()}-${before.getUTCMonth() + 1}`;
    }),
    suite: summed((_, now) => {
      const before = new Date(month(now, -1));
      return `${before.getUTCFullYear()}-${before.getUTCMonth() + 1}`;
    }),
  },
  {
    bug: "reads only the last seven days after three weeks without it",
    world: ["the add-on is down for three weeks"],
    wrong: recorder({ again: 7 }),
    right: recorder({ again: 60 }),
    suite: byTheJob,
  },
  {
    bug: "judges only the newest finished month after ten weeks without it",
    world: ["the add-on is down for ten weeks"],
    wrong: monthly("the newest month"),
    right: monthly("each month"),
    suite: judged,
  },
  {
    bug: "reminds a person who works part time on a free day",
    world: [RECORDS],
    wrong: reminder("Monday to Friday"),
    right: reminder("the person's own days"),
    suite: reminded,
  },
  {
    bug: "counts a running timer as work",
    world: [RECORDS],
    wrong: books({
      seconds: (entry, now) =>
        entry.timeInterval.end
          ? worked(entry)
          : Math.round((now - Date.parse(entry.timeInterval.start)) / 1000),
    }),
    right: books(),
    suite: booked,
  },
  {
    bug: "counts a break as work",
    world: [RECORDS],
    wrong: books({ seconds: (entry) => worked({ ...entry, type: "REGULAR" }) }),
    right: books(),
    suite: booked,
  },
  {
    bug: "leaves out work that ended on another day",
    world: [RECORDS],
    wrong: books({
      seconds: (entry) =>
        entry.timeInterval.end &&
        dayOf(Date.parse(entry.timeInterval.end)) !== dayOf(Date.parse(entry.timeInterval.start))
          ? undefined
          : worked(entry),
    }),
    right: books(),
    suite: booked,
  },
  {
    bug: "does not know the name of an archived project",
    world: [RECORDS],
    wrong: books({ projects: { archived: false } }),
    right: books(),
    suite: booked,
  },
  {
    bug: "forgets the time of a person who left",
    world: [RECORDS],
    wrong: books({ status: "ACTIVE" }),
    right: books(),
    suite: booked,
  },
  {
    bug: "takes a team manager for a member",
    world: [RECORDS],
    wrong: books({
      role: (person) => (roleOf(person) === "TEAM_MANAGER" ? "MEMBER" : roleOf(person)),
    }),
    right: books(),
    suite: booked,
  },
  {
    bug: "takes each team manager for the manager of everybody",
    world: [RECORDS],
    wrong: teams("everybody"),
    right: teams(),
    suite: managed,
  },
  {
    bug: "marks the day before it has read it",
    world: ["one operation fails while the others work"],
    wrong: daily("before the reading"),
    right: daily("after the reading"),
    suite: counted,
  },
  {
    bug: "marks the day before it has read it, and stops there",
    world: ["the process stops in the middle of a job"],
    wrong: daily("before the reading"),
    right: daily("after the reading"),
    suite: counted,
  },
  {
    bug: "stops at the first person whose requests fail, and stores a number for each",
    world: ["the requests of one record fail", RECORDS],
    wrong: summary((entries) => entries.length, untilOneFails, "each person"),
    // It has one total only, and the total of the others would be wrong.
    right: summary((entries) => entries.length, untilOneFails),
    suite: summed((entries) => entries.length),
  },
  {
    bug: "counts each delivery",
    world: ["a delivery comes twice", AN_ENTRY],
    wrong: tally("adds one"),
    right: tally("keeps each"),
    suite: tallied,
  },
  {
    bug: "adds one to a number that another delivery reads at the same time",
    world: ["two deliveries come at the same time", AN_ENTRY],
    wrong: tally("adds one"),
    right: tally("keeps each"),
    suite: tallied,
  },
  {
    bug: "takes a read without an answer for a deleted entry",
    world: ["Clockify hangs on a read", AN_ENTRY],
    wrong: recorder({ gone: () => true }),
    right: recorder(),
    suite: byDeliveries,
  },
  {
    bug: "takes an entry that Clockify does not show yet for a deleted one",
    world: ["a new entry is not found at first", AN_ENTRY],
    wrong: recorder({ gone: () => true }),
    right: recorder(),
    suite: byDeliveries,
  },
  {
    bug: "stores what a delivery says, though a later one came first",
    world: ["two deliveries come in the wrong order", A_MOVE, RECORDS],
    wrong: outOfOrder,
    right: recorder(),
    suite: byDeliveries,
  },
  {
    bug: "stores what a late delivery says",
    world: ["a delivery comes late", A_MOVE, RECORDS],
    wrong: outOfOrder,
    right: recorder(),
    suite: byDeliveries,
  },
  {
    bug: "reads only the last day again when a delivery never came",
    world: ["a delivery never comes", AN_ENTRY],
    wrong: recorder({ again: 1 }),
    right: recorder({ again: 60 }),
    suite: byTheJob,
  },
  {
    bug: "counts a write that Clockify refused",
    world: ["Clockify refuses a write", AN_ENTRY],
    wrong: marker("counts a refused write"),
    right: marker(),
    suite: marked,
  },
  {
    bug: "takes a rate limit for a refusal",
    world: ["Clockify limits the rate of writes for a second", AN_ENTRY],
    wrong: marker("gives up at a rate limit"),
    right: marker(),
    suite: billed,
  },
  {
    bug: "sends the description that the delivery had",
    world: ["a person edits the entry while its delivery is on the way", AN_ENTRY],
    wrong: marker("sends what the delivery says"),
    right: marker(),
    suite: marked,
  },
  {
    bug: "sends an update again with what it read before the wait",
    world: ["a person edits the entry while a 429 is waited out", AN_ENTRY],
    wrong: marker("sends what it read before the wait"),
    right: marker(),
    suite: marked,
  },
  {
    bug: "forgets an entry that one reading of the pages left out",
    world: ["a record goes while a list is read", RECORDS],
    wrong: follower(),
    right: follower("and waits for an answer"),
    suite: followed,
  },
  {
    bug: "forgets an entry when its second look gets no answer",
    world: ["a record goes while a list is read, and the second look fails", RECORDS],
    wrong: follower("and takes no answer for no entry"),
    right: follower("and waits for an answer"),
    suite: followed,
  },
  {
    bug: "sends an update again after a lost answer, with what it read before",
    world: ["a person edits the entry after a write whose answer got lost", AN_ENTRY],
    wrong: marker("sends it again after a lost answer"),
    right: marker(),
    suite: marked,
  },
  {
    bug: "keeps the client that a project had first",
    world: ["a project loses its client, its task and its members", RECORDS],
    wrong: clients("once"),
    right: clients("each time"),
    suite: withClients,
  },
  {
    bug: "reads the people once",
    world: ["a new member joins and logs time", RECORDS],
    wrong: team("once"),
    right: team("each time"),
    suite: summed((entries) => entries.length),
  },
  {
    bug: "takes each save of the settings for a change",
    world: ["an admin saves the settings without a change"],
    wrong: history("takes each save for a change"),
    right: history(),
    suite: unchanged,
  },
  {
    bug: "takes what it knows after a message for what it sent",
    world: ["a person changes an entry while an outside service answers", AN_ENTRY],
    wrong: reporter("keeps what is true after the message"),
    right: reporter(),
    suite: reported,
  },
  {
    bug: "takes what it knows of time off after a message for what it sent",
    world: ["an admin decides on a request while an outside service answers", RECORDS],
    wrong: answers("time off", "keeps what is true after the message"),
    right: answers("time off"),
    suite: answered("timeOffRequests"),
  },
  {
    bug: "takes what it knows of a timesheet after a message for what it sent",
    world: ["an admin decides on a request while an outside service answers", RECORDS],
    wrong: answers("timesheet", "keeps what is true after the message"),
    right: answers("timesheet"),
    suite: answered("approvals"),
  },
];

describe("each default by itself", { timeout: 120_000 }, () => {
  const times = (projects: (count: string[]) => string[][], each: typeof forEachRecord) =>
    defineAddon({
      ...base,
      key: "times",
      jobs: {
        sum: job({
          every: "hour",
          concurrency: "one-per-workspace",
          uses: ["projects.list", "reports.summary"],
          async run(ctx) {
            const all = await listAll(ctx.clockify.projects.list, {});
            const now = ctx.now();
            await each(projects(all.map(({ id }) => id)), async (ids) => {
              const { totals } = await ctx.clockify.reports.summary({
                dateRangeStart: new Date(now - 7 * DAY).toISOString(),
                dateRangeEnd: new Date(now).toISOString(),
                summaryFilter: { groups: ["PROJECT"] },
                projects: { ids, contains: "CONTAINS", status: "ALL" },
              } as never);
              const seconds = (totals as { totalTime?: number }[] | undefined)?.[0]?.totalTime ?? 0;
              for (const id of ids) await ctx.storage.put("time", id, { seconds, at: now });
            });
          },
        }),
      },
    } as never) as CompiledAddon;

  it("fails the report of one project, which a job must survive, and no report of all of them", async () => {
    const FAULT = "the requests of one record fail";
    const only = {
      ...worldWith(FAULT, RECORDS),
      invariants: [],
      steps: [anHour],
      length: 3,
      runs: 6,
    };
    const single = (ids: string[]) => ids.map((id) => [id]);
    const wrong = await checkInvariants({ addon: times(single, untilOneFails), ...only });
    expect(wrong.failures.map(({ invariant }) => invariant)).toEqual([
      "a record that fails stops no other record",
    ]);
    expect(wrong.failures[0]!.message).toMatch(/^While each POST \S+\/reports\/summary of record /);
    const right = await checkInvariants({ addon: times(single, forEachRecord), ...only });
    expect(right.ok, formatInvariantReport(right)).toBe(true);
    expect(right.faults[FAULT]).toBeGreaterThan(0);
    const together = await checkInvariants({
      addon: times((ids) => [ids], untilOneFails),
      ...only,
    });
    expect(together.ok, formatInvariantReport(together)).toBe(true);
  });

  it("splits a new entry only when the add-on left it long enough", async () => {
    const SPLIT = "a person splits an entry";
    const changes = (change: "deletes" | "shortens") =>
      defineAddon({
        ...base,
        key: "cleaner",
        webhooks: {
          entries: webhook({
            events: ["NEW_TIME_ENTRY"],
            uses: ["timeEntries.get", "timeEntries.update", "timeEntries.delete"],
            async handler(ctx) {
              const { id } = ctx.payload as { id: string };
              const now = await ctx.clockify.timeEntries.get({ timeEntryId: id });
              if (change === "deletes") await ctx.clockify.timeEntries.delete({ timeEntryId: id });
              else
                await ctx.clockify.timeEntries.update({
                  timeEntryId: id,
                  body: timeEntryUpdate.body(now, { end: now.timeInterval!.start! }),
                });
            },
          }),
        },
      } as never) as CompiledAddon;
    for (const change of ["deletes", "shortens"] as const) {
      const report = await checkInvariants({
        addon: changes(change),
        ...worldWith(SPLIT),
        invariants: [],
        steps: [{ name: "nothing", run() {} }],
        length: 4,
        runs: 6,
      });
      expect(report.failures, formatInvariantReport(report)).toEqual([]);
      expect(formatInvariantReport(report)).toContain(SPLIT);
    }
  });

  it("keeps the task of an entry that a person edits", async () => {
    const EDIT = "a person edits an entry to nothing and back";
    const project = "64b000000000000000000001";
    const task = "64b000000000000000000002";
    const seed = {
      projects: [
        {
          id: project,
          name: "Inbox",
          public: true,
          archived: false,
          billable: false,
          clientId: "",
          clientName: "",
          color: "#03A9F4",
          template: false,
        },
      ],
      tasks: [{ id: task, projectId: project, name: "Sort", status: "ACTIVE", assigneeIds: [] }],
    };
    const sorter = defineAddon({
      ...base,
      key: "sorter",
      webhooks: {
        entries: webhook({
          events: ["NEW_TIME_ENTRY", "TIMER_STOPPED"],
          uses: ["timeEntries.get", "timeEntries.update"],
          async handler(ctx) {
            const { id } = ctx.payload as { id: string };
            const now = await ctx.clockify.timeEntries.get({ timeEntryId: id });
            if (now.projectId === project ? now.taskId : now.projectId) return;
            await ctx.clockify.timeEntries.update({
              timeEntryId: id,
              body: timeEntryUpdate.body(now, { projectId: project, taskId: task }),
            });
          },
        }),
      },
    } as never) as CompiledAddon;
    const report = await checkInvariants({
      addon: sorter,
      ...worldWith(EDIT, AN_ENTRY),
      emulator: { seed } as never,
      invariants: [
        {
          name: "an entry on Inbox has its task",
          check(world) {
            const rows = world.clock.state.entries.filter((entry) => entry.projectId === project);
            world.compared(rows.length, "an entry");
            const lost = rows.find(({ taskId }) => taskId !== task);
            return lost && `${lost.id} has no task.`;
          },
        },
      ],
      steps: [{ name: "nothing", run() {} }],
      length: 4,
      runs: 8,
    });
    expect(report.steps[EDIT]).toBeGreaterThan(0);
    expect(report.ok, formatInvariantReport(report)).toBe(true);
  });

  it("lets the installing user submit a week, whatever the seed draws", async () => {
    const MOVE = "the installing user changes the time zone and the week start";
    const weeks = defineAddon({
      ...base,
      key: "weeks",
      components: {
        weeks: component.sidebar({
          uses: ["approvals.list"],
          handler: async (ctx: {
            clockify: { approvals: { list(o: object): Promise<unknown> } };
          }) => {
            await ctx.clockify.approvals.list({});
            return "ok";
          },
        }),
      },
    } as never) as CompiledAddon;
    const statuses: number[] = [];
    const report = await checkInvariants({
      addon: weeks,
      ...worldWith(MOVE),
      // The cheaper plans have no approvals.
      setting: { plan: "ENTERPRISE" },
      invariants: [],
      steps: [
        {
          name: "the installing user submits last week",
          async run(world) {
            if (world.random.chance(0.7)) return;
            const day = Math.floor(world.now() / DAY) * DAY - 7 * DAY;
            const start = new Date(day + 36_000_000).toISOString();
            const post = async (path: string, body: object) =>
              (
                await world.userFetch()(
                  `${world.clock.url}/workspaces/${world.workspaceId}${path}`,
                  {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify(body),
                  },
                )
              ).status;
            await post("/time-entries", { start, end: new Date(day + 39_600_000).toISOString() });
            statuses.push(
              await post("/approval-requests", { periodStart: start, period: "WEEKLY" }),
            );
          },
        },
      ],
      length: 4,
      runs: 12,
    });
    expect(report.failures, formatInvariantReport(report)).toEqual([]);
    expect(statuses).toContain(201);
    expect(report.steps[MOVE]).toBeGreaterThan(0);
  });

  it("has a case for each step and each fault", () => {
    const shown = new Set(CASES.map(({ world }) => world[0]));
    const all = [...EVERYDAY_STEPS, ...EVERYDAY_FAULTS].map(({ name }) => name);
    expect(all.filter((name) => !shown.has(name))).toEqual([]);
  });

  it.each(CASES)("$world.0: an add-on that $bug", async ({ world, wrong, right, suite }) => {
    const only = { length: 2, ...suite, ...worldWith(...world), runs: 6 };
    const found = await checkInvariants({ addon: wrong, ...only });
    expect(found.failures.length, formatInvariantReport(found)).toBe(1);

    const [name] = world;
    const report = await checkInvariants({ addon: right, ...only });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    if (name !== RECORDS) expect({ ...report.steps, ...report.faults }[name]).toBeGreaterThan(0);
  });

  it("has nobody who works part time when the add-on plans work, and says why", async () => {
    const planner = defineAddon({
      ...base,
      key: "planner",
      jobs: {
        plan: job({
          every: "hour",
          concurrency: "one-per-workspace",
          uses: [
            "users.list",
            "projects.list",
            "memberProfiles.get",
            "scheduling.list",
            "scheduling.createRecurring",
          ],
          async run(ctx) {
            const day = new Date(ctx.now()).toISOString().slice(0, 10);
            const period = { start: `${day}T00:00:00Z`, end: `${day}T23:59:59Z` };
            // Clockify plans no work on an archived project.
            const [project] = await listAll(ctx.clockify.projects.list, { archived: false });
            const people = await listAll(ctx.clockify.users.list, {
              status: "ACTIVE",
              "include-roles": false,
            });
            await forEachRecord(people, async ({ id }) => {
              const { workingDays } = await ctx.clockify.memberProfiles.get({ userId: id });
              if (!(workingDays ?? WORKWEEK).includes(weekdayOf(day))) return;
              await ctx.clockify.scheduling.createRecurring({
                body: { ...period, userId: id, projectId: project!.id, hoursPerDay: 1 },
              });
            });
          },
        }),
      },
    } as never) as CompiledAddon;
    const report = await checkInvariants({
      addon: planner,
      // The cheaper plans have no scheduling, and everybody works on a Tuesday.
      setting: { plan: "ENTERPRISE", now: "2026-12-15T09:00:00.000Z" },
      invariants: [],
      settled: [
        {
          name: "each Everyday Person has a plan",
          check(world) {
            const planned = new Set(
              recordsOf<{ userId: string }>(world, "assignments").map(({ userId }) => userId),
            );
            const people = recordsOf<{ id: string; name: string }>(world, "users").filter(
              ({ name }) => name === "Everyday Person",
            );
            world.compared(people.length, "a person");
            const without = people.find(({ id }) => !planned.has(id));
            return without && `no plan for ${without.id}`;
          },
        },
      ],
      steps: [anHour],
      settle,
      length: 2,
      runs: 3,
      ...worldWith(RECORDS),
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    expect(report.leftOut).toContainEqual({
      name: "a person who works part time",
      reason: expect.stringContaining("counts the working days"),
    });
  });

  it("logs entries that are exactly as long as a number in the settings", async () => {
    const only = { ...listed, ...worldWith(AN_ENTRY), length: 2, runs: 20 };
    const found = await checkInvariants({
      addon: short("takes the limit itself for too short"),
      ...only,
    });
    expect(found.failures[0]?.message, formatInvariantReport(found)).toContain("has 900 seconds");
    const report = await checkInvariants({ addon: short(), ...only });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
  });

  it("checks a rule that the deliveries keep before a job can repair the mistake", async () => {
    const addon = recorder({ ...wrongTimer, again: 60 });
    const only = {
      ...byTheJob,
      ...worldWith("a person starts a timer and stops it"),
      length: 2,
      runs: 6,
    };
    const repaired = await checkInvariants({ addon, ...only });
    expect(repaired.ok, formatInvariantReport(repaired)).toBe(true);
    const settled = [{ ...sameEntries, delivered: true }];
    const found = await checkInvariants({ addon, ...only, settled });
    expect(found.failures, formatInvariantReport(found)).toMatchObject([
      { invariant: sameEntries.name, phase: "step" },
    ]);
  });

  it("keeps no step of the suite waiting for a read that hung in a default step", async () => {
    // The add-on does one save after the other, so each waits for the reads of those before it.
    let last: Promise<unknown> = Promise.resolve();
    const addon = defineAddon({
      ...base,
      key: "queue",
      settings: limits,
      onSettingsUpdated: {
        uses: ["workspaces.get"],
        async handler(ctx) {
          const read = () => ctx.clockify.workspaces.get();
          await (last = last.then(read, read));
        },
      },
    });
    const HANG = "Clockify hangs on a read";
    const report = await checkInvariants({
      addon,
      ...worldWith(HANG, "an admin saves the settings without a change"),
      invariants: [],
      steps: [
        {
          name: "an admin saves the settings",
          async run(world) {
            const settings = [{ id: "minimum", name: "Minimum minutes", value: 15 }];
            const { ok } = await world.clock.sendLifecycle("SETTINGS_UPDATED", { settings });
            if (!ok) throw new Error("The add-on refused the settings.");
          },
        },
      ],
      runs: 3,
      length: 8,
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    expect(report.faults[HANG]).toBeGreaterThan(0);
  });

  it("lets nobody act who left the workspace or whose timer runs", async () => {
    let looks = 0;
    const report = await checkInvariants({
      addon: recorder(),
      ...byDeliveries,
      ...worldWith(RECORDS),
      invariants: [],
      steps: [
        {
          name: "somebody looks around",
          run(world) {
            const idOf = (name: string) =>
              recordsOf<Person>(world, "users").find((user) => user.name === name)!.id;
            const people = world.people();
            expect(people).toContain(idOf("Everyday Manager"));
            expect(people).not.toContain(idOf("Everyday Timekeeper"));
            const left = idOf("Everyday Leaver");
            expect(people).not.toContain(left);
            expect(() => world.userFetch(left)).toThrow(/has left the workspace/);
            looks++;
          },
        },
      ],
      runs: 1,
      length: 1,
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    expect(looks).toBe(1);
  });
});
