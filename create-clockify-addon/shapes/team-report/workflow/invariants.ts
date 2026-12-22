import {
  defineInvariants,
  type InvariantWorld,
} from "@apet97/clockify-addon-sdk/testing";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MEMBER = "0000000000000000000000b2";

interface TwinEntry {
  readonly id: string;
  readonly userId: string;
  readonly workspaceId: string;
  readonly projectId?: string | null;
  readonly type?: string | null;
  readonly timeInterval: {
    readonly start: string;
    readonly end?: string | null;
  };
}
interface Named {
  readonly id: string;
  readonly name: string;
}

/** The calendar day of an instant in a time zone, worked out here and not by the add-on. */
const dayOf = (instant: number, timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone }).format(instant);

const addDays = (day: string, days: number) =>
  new Date(Date.parse(day) + days * DAY).toISOString().slice(0, 10);

/** The name of a day's weekday, as Clockify writes the start of a week. */
const weekdayOf = (day: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long" })
    .format(Date.parse(day))
    .toUpperCase();

/** The first instant of a day in a time zone, searched here in steps of 15 minutes. */
function startOf(day: string, timeZone: string) {
  let at = Date.parse(day) - 14 * HOUR;
  while (dayOf(at, timeZone) < day) at += HOUR / 4;
  return at;
}

/** Clockify keeps the start and the end of an entry in whole seconds. */
const iso = (at: number) =>
  new Date(Math.floor(at / 1000) * 1000).toISOString();

/** The page for a range of days, as text without markup, with one line for each table row. */
async function read(world: InvariantWorld, from: string, to: string) {
  const response = await world.clock.sendComponent(
    `/components/report?from=${from}&to=${to}`,
  );
  if (!response.ok) throw new Error(`The page answered ${response.status}.`);
  const page = await response.text();
  const rows = [...page.matchAll(/<tr[^>]*>(.*?)<\/tr>/gs)].map(([, row]) =>
    [...row!.matchAll(/<t[hd][^>]*>(.*?)<\/t[hd]>/gs)].map(([, cell]) => cell!),
  );
  return { total: /([\d.]+) hours from/.exec(page)?.[1], rows };
}

/** What the page must show: the sums of the twin's own entries. */
function expected(world: InvariantWorld, from: string, to: string) {
  const { users, projects, entries } = world.clock.state as unknown as {
    users: Named[];
    projects: Named[];
    entries: TwinEntry[];
  };
  const name = (list: readonly Named[], id: string) =>
    list.find((item) => item.id === id)?.name ?? id;
  const sums = new Map<string, number>();
  let total = 0;
  for (const { userId, projectId, type, timeInterval } of entries) {
    const day = dayOf(Date.parse(timeInterval.start), world.setting.timeZone);
    if (!timeInterval.end || (type ?? "REGULAR") !== "REGULAR") continue;
    if (day < from || day > to) continue;
    const time = Date.parse(timeInterval.end) - Date.parse(timeInterval.start);
    total += time;
    for (const line of [
      name(users, userId),
      projectId ? name(projects, projectId) : "No project",
    ])
      sums.set(line, (sums.get(line) ?? 0) + time);
  }
  const hours = (time: number) => (time / HOUR).toFixed(2);
  return {
    total: hours(total),
    rows: [...sums].map(([line, time]) => [line, hours(time)]),
  };
}

const sorted = (rows: readonly (readonly string[])[]) =>
  rows
    .filter(([name]) => name !== "Name")
    .map((row) => row.join(": "))
    .sort()
    .join("; ");

export const invariants = defineInvariants({
  // One run for each time zone that the seeds take in turn.
  runs: 6,
  length: 6,
  // Entries that are there before the add-on: a break and an entry of the other member, on the day of the run.
  emulator: (_seed, { now }) => ({
    seed: {
      entries: ["BREAK", "REGULAR"].map((type, index) => ({
        id: `5eed0000000000000000000${index}`,
        userId: MEMBER,
        type,
        projectId: null,
        billable: false,
        description: "Seeded",
        tagIds: [],
        timeInterval: {
          start: new Date(Date.parse(now) - (index + 1) * HOUR).toISOString(),
          end: new Date(Date.parse(now) - index * HOUR).toISOString(),
        },
      })),
    },
  }),
  // Entries on both edges of a range: one starts at its first instant, and one at the instant at which it is over.
  async setup(world) {
    const { timeZone } = world.setting;
    const today = dayOf(world.now(), timeZone);
    for (const [days, minutes] of [
      [-1, 7],
      [0, 11],
      [1, 13],
    ] as const) {
      const start = startOf(addDays(today, days), timeZone);
      await save(world, MEMBER, {
        start: iso(start),
        end: iso(start + minutes * 60_000),
        description: "At midnight",
      });
    }
  },
  invariants: [
    {
      name: "each line and the total are the hours that Clockify has",
      description:
        "For any range of days, in the time zone of the person who looks, the lines of the people and the projects and the total are the finished working time that starts in the range.",
      async check(world) {
        const today = dayOf(world.now(), world.setting.timeZone);
        const from = addDays(today, world.random.pick([-6, -1, 0])!);
        const to = addDays(today, world.random.pick([0, 1])!);
        const page = await read(world, from, to);
        const wanted = expected(world, from, to);
        if (page.total !== wanted.total)
          return `From ${from} to ${to} the page shows ${page.total} hours. Clockify has ${wanted.total}.`;
        if (sorted(page.rows) !== sorted(wanted.rows))
          return `From ${from} to ${to} the page shows [${sorted(page.rows)}]. Clockify has [${sorted(wanted.rows)}].`;
      },
    },
    {
      name: "the page opens with this week",
      description:
        "Without a choice, the range is the seven days of the week that holds today, from the first day of the week of the person who looks.",
      async check(world) {
        const page = await world.clock.sendComponent("/components/report");
        const [from = "", to = ""] = [
          ...(await page.text()).matchAll(/type="date" value="([\d-]*)"/g),
        ].map(([, day]) => day!);
        const today = dayOf(world.now(), world.setting.timeZone);
        if (
          weekdayOf(from) !== world.setting.weekStart ||
          to !== addDays(from, 6) ||
          today < from ||
          today > to
        )
          return `On ${today}, with weeks from ${world.setting.weekStart}, the page opens with ${from} to ${to}.`;
      },
    },
    {
      name: "a member does not see the team's hours",
      async check(world) {
        const { status } = await world.clock.sendComponent(
          "/components/report",
          { user: MEMBER, role: "member" },
        );
        if (status !== 403) return `The page answered a member ${status}.`;
      },
    },
  ],
  steps: [
    {
      name: "a person saves an entry around midnight",
      weight: 3,
      async run(world) {
        const { users, projects } = world.clock.state as unknown as {
          users: Named[];
          projects: Named[];
        };
        const user = world.random.pick(users)!.id;
        const start =
          Math.floor(world.now() / HOUR) * HOUR -
          world.random.int(5 * 24) * HOUR;
        const project = world.random.pick([undefined, ...projects]);
        await save(world, user, {
          start: iso(start),
          end: iso(start + (1 + world.random.int(180)) * 60_000),
          description: "Work",
          ...(project && { projectId: project.id }),
        });
      },
    },
    {
      name: "a person starts a timer",
      run: (world) =>
        save(world, undefined, {
          start: iso(world.now() - HOUR),
          description: "Running",
        }),
    },
    {
      name: "a new week starts in the user's time zone or in UTC",
      async run(world) {
        const { timeZone, weekStart } = world.setting;
        let day = addDays(dayOf(world.now(), timeZone), 1);
        while (weekdayOf(day) !== weekStart) day = addDays(day, 1);
        // Halfway between the two midnights, the new week has begun in only one of the two zones.
        const between = (startOf(day, timeZone) + Date.parse(day)) / 2;
        await world.advance(Math.max(0, between - world.now()));
      },
    },
  ],
});

async function save(
  world: InvariantWorld,
  user: string | undefined,
  body: object,
) {
  const response = await world.userFetch(user)(
    new Request(
      `${world.clock.url}/workspaces/${world.workspaceId}/time-entries`,
      {
        method: "POST",
        headers: { "x-api-key": "local", "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    ),
  );
  if (!response.ok)
    throw new Error(`Saving an entry returned ${response.status}.`);
}
