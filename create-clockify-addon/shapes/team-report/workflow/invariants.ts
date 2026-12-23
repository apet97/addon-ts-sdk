import {
  defineInvariants,
  type InvariantUser,
  type InvariantWorld,
} from "@apet97/clockify-addon-sdk/testing";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MEMBER = "0000000000000000000000b2";
/** The rows that Clockify gives in one page of a report. */
const PAGE = 200;

/** What a person does to the entries when the add-on has read the first page of a report and there are more. */
const changes = new WeakMap<object, () => Promise<unknown>>();

interface Project {
  readonly id: string;
  readonly name: string;
  readonly clientId?: string | null;
  readonly public: boolean;
  readonly memberships?: readonly { readonly userId: string }[] | null;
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

/** The label of a person. Two people with one name have their email address beside it. */
function personName(users: readonly InvariantUser[], id: string) {
  const user = users.find((item) => item.id === id);
  if (!user) return id;
  const namesakes = users.filter(({ name }) => name === user.name);
  return namesakes.length > 1 ? `${user.name} (${user.email})` : user.name;
}

/** The label of a project. Two projects with one name have their client beside it, also when only one of them has time. */
function projectName(world: InvariantWorld, { name, clientId }: Project) {
  const { clients, projects } = world.clock.state as unknown as {
    readonly clients: readonly { readonly id: string; readonly name: string }[];
    readonly projects: readonly Project[];
  };
  const namesakes = projects.filter((item) => item.name === name);
  const clientName = clients.find(({ id }) => id === clientId)?.name;
  return namesakes.length > 1 ? `${name} (${clientName || "no client"})` : name;
}

/** What the page must show: the sums of the twin's own entries. Two people or projects with one name have a line each. */
function expected(world: InvariantWorld, from: string, to: string) {
  const { users, entries } = world.clock.state;
  const projects = world.clock.state.projects as readonly Project[];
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
      project
        ? [project.id, projectName(world, project)]
        : ["none", "No project"],
    ] as const)
      lines.set(id, { name, time: time + (lines.get(id)?.time ?? 0) });
  }
  const hours = (time: number) => (time / HOUR).toFixed(2);
  return {
    total: hours(total),
    rows: [...lines.values()].map(({ name, time }) => [name, hours(time)]),
  };
}

/** What the page for a range of days shows and Clockify does not have. */
async function difference(world: InvariantWorld, from: string, to: string) {
  const page = await read(world, from, to);
  const wanted = expected(world, from, to);
  world.note(`the page for ${from} to ${to}`);
  if (page.total !== wanted.total)
    return `From ${from} to ${to} the page shows ${page.total} hours. Clockify has ${wanted.total}.`;
  if (sorted(page.rows) !== sorted(wanted.rows))
    return `From ${from} to ${to} the page shows [${sorted(page.rows)}]. Clockify has [${sorted(wanted.rows)}].`;
  // The first line of a table stands below its head, which has no number.
  const low = page.rows.find(
    ([, hours], at) => Number(hours) > Number(page.rows[at - 1]?.[1]),
  );
  if (low)
    return `From ${from} to ${to} the line "${low.join(": ")}" stands below one with fewer hours.`;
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
  // Entries that are there before the add-on: a break and more entries of the other member than one page of a report has.
  emulator: (_seed, { now }) => ({
    seed: {
      entries: Array.from({ length: PAGE + 5 }, (_, index) => ({
        id: `5eed${String(index).padStart(20, "0")}`,
        userId: MEMBER,
        type: index ? "REGULAR" : "BREAK",
        projectId: null,
        billable: false,
        description: "Seeded",
        tagIds: [],
        timeInterval: {
          start: iso(Date.parse(now) - ((index + 1) * HOUR) / 3),
          end: iso(Date.parse(now) - (index * HOUR) / 3),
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
    // Work on a project whose name another project without any time has.
    const { id: projectId } = await post(world, "projects", undefined, {
      name: "Site",
      isPublic: true,
    });
    const { id: clientId } = await post(world, "clients", undefined, {
      name: "Acme",
    });
    await post(world, "projects", undefined, { name: "Site", clientId });
    await save(world, MEMBER, {
      start: iso(world.now() - HOUR),
      end: iso(world.now()),
      description: "On site",
      projectId,
    });
  },
  async transport(request, next, world) {
    const answer = await next(request);
    const change = changes.get(world.clock);
    if (!change || !request.url.endsWith("/reports/detailed")) return answer;
    const { timeentries = [] } = (await answer.clone().json()) as {
      timeentries?: readonly unknown[];
    };
    if (timeentries.length < PAGE) return answer;
    changes.delete(world.clock);
    await change();
    return answer;
  },
  invariants: [
    {
      name: "each line and the total are the hours that Clockify has",
      description:
        "For any range of days, in the time zone of the person who looks, the lines of the people and the projects and the total are the finished working time that starts in the range. The most hours come first.",
      async check(world) {
        const today = dayOf(world.now(), world.setting.timeZone);
        const from = addDays(today, world.random.pick([-6, -1, 0])!);
        const to = addDays(today, world.random.pick([0, 1])!);
        world.compared(
          expected(world, from, to).rows.length,
          "working time of the last days",
        );
        return difference(world, from, to);
      },
    },
    {
      name: "the page opens with this week",
      description:
        "Without a choice, the range is the seven days of the week that holds today, from the first day of the week of the person who looks.",
      async check(world) {
        world.compared(1, "a page that opens");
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
      name: "a person saves or deletes an entry while the page reads a long report",
      weight: 2,
      async run(world) {
        const newest = world.clock.state.entries
          .filter(({ id }) => id.startsWith("5eed"))
          .sort((a, b) =>
            b.timeInterval.start.localeCompare(a.timeInterval.start),
          )[0];
        changes.set(
          world.clock,
          newest && world.random.chance(0.5)
            ? () => send(world, "DELETE", `time-entries/${newest.id}`)
            : () =>
                save(world, MEMBER, {
                  start: iso(world.now() - HOUR / 2),
                  end: iso(world.now()),
                  description: "At the same time",
                }),
        );
        const today = dayOf(world.now(), world.setting.timeZone);
        const wrong = await difference(world, addDays(today, -6), today);
        changes.delete(world.clock);
        if (wrong) throw new Error(wrong);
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

async function send(
  world: InvariantWorld,
  method: string,
  path: string,
  user?: string,
  body?: object,
) {
  const response = await world.userFetch(user)(
    new Request(`${world.clock.url}/workspaces/${world.workspaceId}/${path}`, {
      method,
      headers: { "x-api-key": "local", "content-type": "application/json" },
      ...(body && { body: JSON.stringify(body) }),
    }),
  );
  if (!response.ok) throw new Error(await response.text());
  return response;
}

const post = async (
  world: InvariantWorld,
  path: string,
  user: string | undefined,
  body: object,
) =>
  (await (await send(world, "POST", path, user, body)).json()) as {
    id: string;
  };

const save = (world: InvariantWorld, user: string | undefined, body: object) =>
  post(world, "time-entries", user, body);
