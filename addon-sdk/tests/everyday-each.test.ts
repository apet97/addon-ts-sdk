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
  webhook,
  writeOnce,
  type CompiledAddon,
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
  readonly roles?: readonly { readonly role?: string }[] | null;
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
const summary = (sums: Sums, each: typeof forEachRecord = forEachRecord) =>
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

/** An add-on whose hourly job remembers when it first saw each entry. It reads pages of one entry. */
const follower = (confirms: boolean) =>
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
          const again = confirms ? await read() : seen;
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
  "counts a refused write" | "sends what it read before the wait" | "sends what the delivery says";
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
            bug === "sends what it read before the wait"
              ? await writeOnce(() => write(entry))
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
    bug: "stops at the first person whose requests fail",
    world: ["the requests of one record fail", RECORDS],
    wrong: summary((entries) => entries.length, untilOneFails),
    right: summary((entries) => entries.length),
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
    wrong: follower(false),
    right: follower(true),
    suite: followed,
  },
];

describe("each default by itself", { timeout: 120_000 }, () => {
  it("has a case for each step and each fault", () => {
    const shown = new Set(CASES.map(({ world }) => world[0]));
    const all = [...EVERYDAY_STEPS, ...EVERYDAY_FAULTS].map(({ name }) => name);
    // The add-on answers these two one after the other, because nothing in this process makes the first one wait.
    const without = ["two deliveries come at the same time"];
    expect(all.filter((name) => !shown.has(name))).toEqual(without);
  });

  it.each(CASES)("$world.0: an add-on that $bug", async ({ world, wrong, right, suite }) => {
    const only = { ...suite, ...worldWith(...world), length: 2, runs: 6 };
    const found = await checkInvariants({ addon: wrong, ...only });
    expect(found.failures.length, formatInvariantReport(found)).toBe(1);

    const [name] = world;
    const report = await checkInvariants({ addon: right, ...only });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    if (name !== RECORDS) expect({ ...report.steps, ...report.faults }[name]).toBeGreaterThan(0);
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
