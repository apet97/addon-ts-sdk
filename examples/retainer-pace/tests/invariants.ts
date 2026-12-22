/**
 * What the retainers must be right about, checked with checkInvariants of @apet97/clockify-addon-sdk/testing against
 * the Clockify twin. The owner logs, times, moves, deletes and restores entries, an admin gives a project to the
 * client and takes it away, an admin saves another time zone after the hours were counted, and hours pass. The rule
 * reads the page, and counts for itself from the entries and projects that Clockify holds.
 */
import {
  defineInvariants,
  type InvariantSetting,
  type InvariantWorld,
} from "@apet97/clockify-addon-sdk/testing";
import { createClockifyClient } from "@apet97/clockify115-sdk";
import { reportQuery } from "@apet97/clockify115-sdk/report-query";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const CLIENT = "00000000000000000000c001";
const SITE = "00000000000000000000a001";
const APP = "00000000000000000000a002";
const OTHER = "00000000000000000000a003";
const ZONES = ["UTC", "Asia/Tokyo", "America/New_York"] as const;
const HOURS = 40;
/** What an hour on the project Site earns, and the amount of its retainer, in minor units. */
const RATE = 5_000;
const AMOUNT = 100_000;

interface TwinEntry {
  readonly id: string;
  readonly projectId?: string | null;
  readonly billable?: boolean;
  readonly timeInterval: {
    readonly start: string;
    readonly end?: string | null;
  };
}
interface TwinProject {
  readonly id: string;
  readonly name: string;
  readonly clientId?: string | null;
}

const project = (id: string, name: string, clientId: string) => ({
  id,
  name,
  clientId,
  billable: true,
  public: true,
  archived: false,
  color: "#03a9f4",
  template: false,
});

/** What the steps of one run did: the zone the admin chose, and the deleted entries. */
interface Run {
  zone: (typeof ZONES)[number];
  readonly deleted: string[];
}
const runs = new WeakMap<object, Run>();
function runOf(world: InvariantWorld): Run {
  const known = runs.get(world.clock);
  if (known) return known;
  const made: Run = { zone: "UTC", deleted: [] };
  runs.set(world.clock, made);
  return made;
}

const finished = (world: InvariantWorld) =>
  (world.clock.state.entries as readonly TwinEntry[]).filter(
    (entry) => entry.timeInterval.end,
  );
/** Clockify keeps the start and the end of an entry in whole seconds. */
const iso = (at: number) =>
  new Date(Math.floor(at / 1000) * 1000).toISOString();
/** The finished entries that the steps made. The harness has entries of other people beside them. */
const own = (world: InvariantWorld) =>
  finished(world).filter(({ id }) => !world.everyday(id));

async function send(
  world: InvariantWorld,
  method: string,
  path: string,
  body?: unknown,
) {
  const response = await world.userFetch()(
    new Request(`${world.clock.url}/workspaces/${world.workspaceId}${path}`, {
      method,
      headers: { "x-api-key": "local", "content-type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    }),
  );
  if (!response.ok)
    throw new Error(
      `${method} ${path} returned ${response.status}: ${await response.text()}`,
    );
  world.note(`${method} ${path}`);
}

const pickProject = ({ random }: InvariantWorld) =>
  random.pick([SITE, APP, OTHER])!;
/** The hours of the day in UTC at which a day starts in one of the zones. */
const MIDNIGHTS = [0, 4, 5, 15, 24];
/**
 * Up to four hours in whole seconds, but not past a midnight of one of the zones: the twin has no recorded report with
 * an entry that crosses the end of its range.
 */
function length({ random }: InvariantWorld, start: number) {
  const day = Math.floor(start / (24 * HOUR)) * 24 * HOUR;
  const next = MIDNIGHTS.map((hour) => day + hour * HOUR).find(
    (at) => at > start,
  )!;
  return Math.min((1 + random.int(14_400)) * 1000, next - start);
}

/** Save both retainers in the run's time zone, as an admin does: a month for the project, a week for the client. */
async function save(world: InvariantWorld) {
  const { zone } = runOf(world);
  for (const retainer of [
    {
      target: "project",
      id: SITE,
      period: "month",
      amount: (AMOUNT / 100).toFixed(2),
      currency: world.setting.currency,
    },
    { target: "client", id: CLIENT, period: "week" },
  ]) {
    const saved = await world.action("/actions/save", {
      ...retainer,
      hours: HOURS,
      days: 30,
      startDay: iso(world.now() - 60 * DAY).slice(0, 10),
      timeZone: zone,
      rollover: "none",
    });
    const text = await saved.text();
    if (saved.status !== 200)
      throw new Error(`The settings answered ${saved.status}: ${text}`);
    const { reconcile } = JSON.parse(text) as {
      reconcile: { subjectId?: string };
    };
    if (reconcile.subjectId) await world.finished(reconcile.subjectId);
  }
  world.note(`retainers in ${zone}`);
}

/** The last local midnight in the run's zone on a day that starts a period. */
function periodStart(
  world: InvariantWorld,
  starts: (day: { weekday: string; day: string }) => boolean,
) {
  const format = new Intl.DateTimeFormat("en-GB", {
    timeZone: runOf(world).zone,
    weekday: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  let at = Math.floor(world.now() / (15 * MINUTE)) * 15 * MINUTE;
  for (;;) {
    const parts = new Map(
      format.formatToParts(at).map(({ type, value }) => [type, value]),
    );
    if (
      parts.get("hour") === "00" &&
      parts.get("minute") === "00" &&
      starts({
        weekday: parts.get("weekday")!.toUpperCase(),
        day: parts.get("day")!,
      })
    )
      return at;
    at -= 15 * MINUTE;
  }
}

/** The finished entries that Clockify holds on these projects since the start of the period. */
const entriesIn = (
  world: InvariantWorld,
  projects: readonly string[],
  since: number,
) =>
  finished(world).filter(
    ({ projectId, timeInterval: { start } }) =>
      projectId &&
      projects.includes(projectId) &&
      Date.parse(start) >= since &&
      Date.parse(start) <= world.now(),
  );

/** Their hours, as the page writes them. */
function held(...period: Parameters<typeof entriesIn>) {
  const seconds = entriesIn(...period).reduce(
    (sum, { timeInterval: { start, end } }) =>
      sum + (Date.parse(end!) - Date.parse(start)) / 1000,
    0,
  );
  return `${(seconds / 3600).toFixed(1)} h of ${HOURS.toFixed(1)} h`;
}

/** What the page shows in one column for each retainer, by its name. */
async function shownIn(world: InvariantWorld, path: string, label: string) {
  const response = await world.clock.sendComponent(path);
  const html = await response.text();
  if (response.status !== 200)
    throw new Error(`The page returned ${response.status}: ${html}`);
  const rows = [...html.matchAll(/<tr>([^]*?)<\/tr>/g)].map(([, row]) =>
    [...row!.matchAll(/<t[hd][^>]*>([^<]*)<\/t[hd]>/g)].map(
      ([, cell]) => cell!,
    ),
  );
  const column = rows[0]?.indexOf(label) ?? -1;
  return new Map(rows.map((cells) => [cells[0]!, cells[column]!]));
}
const used = (world: InvariantWorld) =>
  shownIn(world, "/components/overview", "Used");

const monthStart = (world: InvariantWorld) =>
  periodStart(world, ({ day }) => day === "1");

/** What Clockify itself reports as earned on Site since the start of the month, or undefined when the plan refuses it. */
async function earned(world: InvariantWorld) {
  const { zone } = runOf(world);
  const day = (at: number) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(at);
  const workspace = createClockifyClient({
    apiKey: "local",
    fetch: world.userFetch(),
    maxRetries: 0,
  }).workspace(world.workspaceId);
  try {
    const report = await reportQuery(workspace, {
      from: day(monthStart(world)),
      through: day(world.now()),
      timeZone: zone,
    })
      .where({ projects: [SITE] })
      .groupBy("PROJECT")
      .summary();
    if (report.amountsHidden) return;
    return Math.round(report.amounts.byCurrency[0]?.amounts.EARNED ?? 0);
  } catch (error) {
    if ((error as { statusCode?: unknown }).statusCode === 403) return;
    throw error;
  }
}

export const retainerInvariants = defineInvariants({
  // Twelve seeds have each plan, zone, currency and role at least once.
  runs: 12,
  emulator: (_seed: number, { currency }: InvariantSetting) => ({
    seed: {
      clients: [{ id: CLIENT, name: "Acme" }],
      projects: [
        {
          ...project(SITE, "Site", CLIENT),
          hourlyRate: { amount: RATE, currency },
        },
        project(APP, "App", CLIENT),
        project(OTHER, "Other", ""),
      ],
      entries: [],
    },
  }),
  async setup(world) {
    // The twin has entries of its own, without rates.
    const entries = world.clock.state.entries as { id: string }[];
    entries.splice(
      0,
      Infinity,
      ...entries.filter(({ id }) => world.everyday(id)),
    );
    await save(world);
  },
  steps: [
    {
      name: "the owner logs an entry",
      weight: 4,
      run(world) {
        // Two entries that start together have no recorded order in a report.
        const start =
          world.clock.now() -
          (4 + world.random.int(240)) * HOUR -
          world.random.int(3600) * 1000;
        return send(world, "POST", "/time-entries", {
          start: iso(start),
          end: iso(start + length(world, start)),
          // Clockify refuses a billable entry on a plan without billable rates.
          billable: world.setting.plan !== "FREE" && world.random.chance(0.7),
          description: "Work",
          projectId: pickProject(world),
        });
      },
    },
    {
      name: "the owner starts a timer and stops it",
      weight: 2,
      async run(world) {
        await send(world, "POST", "/time-entries", {
          start: iso(world.clock.now()),
          description: "Timer",
          projectId: pickProject(world),
        });
        await world.advance(length(world, world.clock.now()));
        await send(world, "PATCH", `/user/${world.clock.userId}/time-entries`, {
          end: iso(world.clock.now()),
        });
      },
    },
    {
      name: "the owner changes the length of an entry, and may change it back",
      weight: 2,
      async run(world) {
        const entry = world.random.pick(own(world));
        if (!entry) return;
        const { start, end } = entry.timeInterval;
        const change = (to: string) =>
          send(world, "PUT", `/time-entries/${entry.id}`, {
            start,
            end: to,
            billable: entry.billable ?? false,
            description: "Work",
            projectId: entry.projectId,
          });
        const from = Date.parse(start);
        await change(iso(from + length(world, from)));
        if (world.random.chance(0.5)) await change(end!);
      },
    },
    {
      // The twin has no recording of an update that changes the project, so the event of this change is lost too.
      name: "the owner moves an entry to another project, and no event arrives",
      run(world) {
        const entry = world.random.pick(own(world));
        if (!entry) return;
        const projectId = pickProject(world);
        Object.assign(entry, { projectId });
        world.note(`${entry.id} is on ${projectId}`);
      },
    },
    {
      name: "the owner deletes an entry",
      async run(world) {
        const entry = world.random.pick(own(world));
        if (!entry) return;
        await send(world, "DELETE", `/time-entries/${entry.id}`);
        runOf(world).deleted.push(entry.id);
      },
    },
    {
      name: "the owner restores a deleted entry",
      async run(world) {
        const timeEntryId = runOf(world).deleted.pop();
        if (!timeEntryId) return;
        const twin = world.clock as unknown as {
          act(name: string, input: object): Promise<unknown>;
        };
        await twin.act("timeEntries.restore", { timeEntryId });
        world.note(`restored ${timeEntryId}`);
      },
    },
    {
      name: "an admin gives a project to the client, or takes it away",
      run(world) {
        const { id, name, clientId } = world.random.pick(
          (world.clock.state.projects as readonly TwinProject[]).filter(
            ({ id }) => !world.everyday(id),
          ),
        )!;
        return send(world, "PUT", `/projects/${id}`, {
          name,
          clientId: clientId ? "" : CLIENT,
          isPublic: true,
        });
      },
    },
    {
      name: "an admin saves another time zone for the retainers",
      run(world) {
        runOf(world).zone = world.random.pick(ZONES)!;
        return save(world);
      },
    },
    {
      name: "an hour passes",
      async run(world) {
        world.note(JSON.stringify(await world.runSchedules()));
      },
    },
    {
      name: "the add-on's process restarts",
      run: (world) => world.restart({ crash: world.random.chance(0.5) }),
    },
  ],
  faults: [
    { kind: "webhook-lost" },
    { kind: "webhook-repeat" },
    { kind: "clockify-429", operation: "timeEntries.get", retryAfter: 0 },
    { kind: "server-error", operation: "reports.detailed" },
  ],
  invariants: [
    {
      name: "the page answers in every world",
      async check(world) {
        world.compared((await used(world)).size, "a retainer on the page");
      },
    },
  ],
  settled: [
    {
      name: "each retainer counts what Clockify holds in its period",
      delivered: true,
      async check(world) {
        const shown = await used(world);
        const ofClient = (world.clock.state.projects as readonly TwinProject[])
          .filter(({ clientId }) => clientId === CLIENT)
          .map(({ id }) => id);
        for (const [name, expected] of [
          ["Site (project)", held(world, [SITE], monthStart(world))],
          [
            "Acme (client)",
            held(
              world,
              ofClient,
              periodStart(
                world,
                ({ weekday }) => weekday === world.setting.workspaceWeekStart,
              ),
            ),
          ],
        ] as const) {
          world.compared(
            Number(!expected.startsWith("0.0 h")),
            "a finished entry on a project of a retainer in its period",
          );
          if (shown.get(name) !== expected)
            return `${name} shows "${shown.get(name)}", but Clockify holds ${expected}.`;
        }
      },
    },
    {
      name: "the amount of a retainer is what Clockify reports, or the page says that Clockify hides it",
      async check(world) {
        const shown = (
          await shownIn(world, "/components/retainers", "Amount")
        ).get("Site (project)");
        const { currency } = world.setting;
        const money = (minor: number) =>
          new Intl.NumberFormat("en", { style: "currency", currency }).format(
            minor / 100,
          );
        const minor = await earned(world);
        world.compared(Number(Boolean(minor)), "a billable entry on Site");
        // Without an entry in the month there is nothing to hide.
        const hidden =
          minor === undefined &&
          entriesIn(world, [SITE], monthStart(world)).length > 0;
        const expected = hidden
          ? `${money(AMOUNT)} budget. Clockify hides rates from this add-on.`
          : `${money(minor ?? 0)} of ${money(AMOUNT)}`;
        if (shown !== expected)
          return `The amount of Site is "${shown}", but it should be "${expected}".`;
      },
    },
  ],
});
