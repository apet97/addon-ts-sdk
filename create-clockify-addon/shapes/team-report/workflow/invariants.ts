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
interface Person extends Named {
  readonly email: string;
}
interface Project extends Named {
  readonly public: boolean;
  readonly memberships?: readonly { readonly userId: string }[] | null;
}

/** The calendar day of an instant in a time zone, worked out here and not by the add-on. */
const dayOf = (instant: number, timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone }).format(instant);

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

/** The label of a person. Two people with one name have their email address beside it. */
function personName(users: readonly Person[], id: string) {
  const user = users.find((item) => item.id === id);
  if (!user) return id;
  const namesakes = users.filter(({ name }) => name === user.name);
  return namesakes.length > 1 ? `${user.name} (${user.email})` : user.name;
}

/** What the page must show: the sums of the twin's own entries. Two people or projects with one name have a line each. */
function expected(world: InvariantWorld, from: string, to: string) {
  const { users, projects, entries } = world.clock.state as unknown as {
    users: Person[];
    projects: Named[];
    entries: TwinEntry[];
  };
  const lines = new Map<string, { name: string; time: number }>();
  let total = 0;
  for (const { userId, projectId, type, timeInterval } of entries) {
    const day = dayOf(Date.parse(timeInterval.start), world.setting.timeZone);
    if (!timeInterval.end || (type ?? "REGULAR") !== "REGULAR") continue;
    if (day < from || day > to) continue;
    const time = Date.parse(timeInterval.end) - Date.parse(timeInterval.start);
    total += time;
    const project = projects.find(({ id }) => id === projectId);
    for (const [id, name] of [
      [userId, personName(users, userId)],
      [project?.id ?? "none", project?.name ?? "No project"],
    ] as const)
      lines.set(id, { name, time: time + (lines.get(id)?.time ?? 0) });
  }
  const hours = (time: number) => (time / HOUR).toFixed(2);
  return {
    total: hours(total),
    rows: [...lines.values()].map(({ name, time }) => [name, hours(time)]),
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
  invariants: [
    {
      name: "each line and the total are the hours that Clockify has",
      description:
        "For any range of days, in the time zone of the person who looks, the lines of the people and the projects and the total are the finished working time that starts in the range.",
      async check(world) {
        const today = dayOf(world.now(), world.setting.timeZone);
        const shift = (days: number) =>
          new Date(Date.parse(today) + days * DAY).toISOString().slice(0, 10);
        const from = shift(world.random.pick([-6, -1, 0])!);
        const to = shift(world.random.pick([0, 1])!);
        const page = await read(world, from, to);
        const wanted = expected(world, from, to);
        world.compared(wanted.rows.length, "working time of the last days");
        if (page.total !== wanted.total)
          return `From ${from} to ${to} the page shows ${page.total} hours. Clockify has ${wanted.total}.`;
        if (sorted(page.rows) !== sorted(wanted.rows))
          return `From ${from} to ${to} the page shows [${sorted(page.rows)}]. Clockify has [${sorted(wanted.rows)}].`;
      },
    },
    {
      name: "a member does not see the team's hours",
      async check(world) {
        const { status } = await world.clock.sendComponent(
          "/components/report",
          { user: MEMBER, role: "member" },
        );
        world.compared(1, "a member who opens the page");
        if (status !== 403) return `The page answered a member ${status}.`;
      },
    },
  ],
  steps: [
    {
      name: "a person saves an entry around midnight",
      weight: 3,
      async run(world) {
        const user = world.random.pick(world.people());
        if (!user) return;
        // Clockify refuses an entry on a private project whose members do not include the person.
        const projects = (
          world.clock.state.projects as readonly Project[]
        ).filter(
          (item) =>
            !world.everyday(item.id) &&
            (item.public ||
              item.memberships?.some((row) => row.userId === user)),
        );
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
