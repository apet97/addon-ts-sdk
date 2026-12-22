/**
 * What the budgets must be right about, checked with checkInvariants of @apet97/clockify-addon-sdk/testing against
 * the Clockify twin. The owner logs, times, moves, deletes and restores entries, an admin changes the time zone of the
 * budgets after they were counted, and hours pass. The rules read the page, and count for themselves from the entries
 * that Clockify holds.
 */
import {
  defineInvariants,
  type InvariantSetting,
  type InvariantWorld,
} from "@apet97/clockify-addon-sdk/testing";
import { reportQuery } from "@apet97/clockify115-sdk/report-query";
import { createClockifyClient } from "@apet97/clockify115-sdk";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** A project with a time budget for good, one with a time budget each week, one with a money budget, one with none. */
const SITE = "00000000000000000000a001";
const WEEKLY = "00000000000000000000a002";
const APP = "00000000000000000000a003";
const OTHER = "00000000000000000000a004";
const HOURS = 10;
const CENTS = 100_000;
/** What an hour on the project with the money budget earns, in minor units. */
const RATE = 5_000;
const ZONES = ["UTC", "Asia/Tokyo", "America/New_York"] as const;
const THRESHOLDS = [50, 80, 100] as const;

interface TwinEntry {
  readonly id: string;
  readonly projectId?: string | null;
  readonly billable?: boolean;
  readonly timeInterval: {
    readonly start: string;
    readonly end?: string | null;
  };
}

const estimate = (hours: number) => ({
  active: true,
  estimate: `PT${hours}H`,
  includeNonBillable: true,
  type: "MANUAL",
});
const project = (id: string, name: string, budget: object = {}) => ({
  id,
  name,
  clientId: "",
  billable: true,
  public: true,
  archived: false,
  color: "#03a9f4",
  template: false,
  ...budget,
});

/** What the steps of one run did: the zone the admin chose, the deleted entries, and the alerts that arrived. */
interface Run {
  zone: (typeof ZONES)[number];
  readonly deleted: string[];
  readonly arrived: string[];
}
const runs = new WeakMap<object, Run>();
function runOf(world: InvariantWorld): Run {
  const known = runs.get(world.clock);
  if (known) return known;
  const made: Run = { zone: "UTC", deleted: [], arrived: [] };
  runs.set(world.clock, made);
  return made;
}

const entriesOf = (world: InvariantWorld) =>
  world.clock.state.entries as readonly TwinEntry[];
const finished = (world: InvariantWorld) =>
  entriesOf(world).filter((entry) => entry.timeInterval.end);
const iso = (at: number) => new Date(at).toISOString();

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
  // 501: the twin has no measured answer for this change of a person, and it changed nothing. The run goes on.
  const failure = !response.ok ? ": " + (await response.text()) : "";
  world.note(`${method} ${path}: ${response.status}${failure}`);
  if (failure && response.status !== 501)
    throw new Error(`${method} ${path} returned ${response.status}${failure}`);
}

const pickProject = ({ random }: InvariantWorld) =>
  random.pick([SITE, WEEKLY, WEEKLY, APP, OTHER])!;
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
/** Clockify refuses a billable entry on a plan without billable rates. */
const billable = ({ random, setting }: InvariantWorld) =>
  setting.plan !== "FREE" && random.chance(0.7);
const stop = (world: InvariantWorld) =>
  send(world, "PATCH", `/user/${world.clock.userId}/time-entries`, {
    end: iso(world.clock.now()),
  });

async function configure(world: InvariantWorld) {
  const { zone } = runOf(world);
  const saved = await world.action("/actions/configure", {
    thresholds: THRESHOLDS.join(", "),
    destination: "https://hooks.example.com/budgets",
    secret: "a signing secret of 32 characters",
    timeZone: zone,
  });
  const text = await saved.text();
  if (saved.status !== 200)
    throw new Error(`The settings answered ${saved.status}: ${text}`);
  world.note(`budgets in ${zone}`);
  const { recompute } = JSON.parse(text) as {
    recompute: { subjectId?: string };
  };
  if (recompute.subjectId) await world.finished(recompute.subjectId);
}

/** The instant the current week began in the zone: the last local midnight on the workspace's first day. */
function weekStarted(world: InvariantWorld) {
  const format = new Intl.DateTimeFormat("en-GB", {
    timeZone: runOf(world).zone,
    weekday: "long",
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
      parts.get("weekday")?.toUpperCase() ===
        world.setting.workspaceWeekStart &&
      parts.get("hour") === "00" &&
      parts.get("minute") === "00"
    )
      return at;
    at -= 15 * MINUTE;
  }
}

const secondsIn = (
  world: InvariantWorld,
  projectId: string,
  since = Number.NEGATIVE_INFINITY,
) =>
  finished(world)
    .filter(
      (entry) =>
        entry.projectId === projectId &&
        Date.parse(entry.timeInterval.start) >= since &&
        Date.parse(entry.timeInterval.start) <= world.now(),
    )
    .reduce(
      (sum, { timeInterval: { start, end } }) =>
        sum + (Date.parse(end!) - Date.parse(start)) / 1000,
      0,
    );

/** The text of each cell of each table row of the page, by the first cell. */
async function rows(world: InvariantWorld) {
  const response = await world.clock.sendComponent("/components/alerts");
  const html = await response.text();
  if (response.status !== 200)
    throw new Error(`The page returned ${response.status}: ${html}`);
  return [...html.matchAll(/<tr>([^]*?)<\/tr>/g)].map(([, row]) =>
    [...row!.matchAll(/<t[hd][^>]*>([^<]*)<\/t[hd]>/g)].map(
      ([, cell]) => cell!,
    ),
  );
}

const cell = (all: readonly string[][], name: string, unit: string) => {
  const row = all.find(
    ([first, budget = ""]) =>
      first === name && budget.includes("h") === (unit === "time"),
  );
  if (!row) throw new Error(`The page has no ${unit} budget for ${name}.`);
  return row[2]!;
};

/** What Clockify itself reports as earned on the money budget's project, or undefined when the plan refuses it. */
async function earned(world: InvariantWorld) {
  const workspace = createClockifyClient({
    apiKey: "local",
    fetch: world.userFetch(),
    maxRetries: 0,
  }).workspace(world.workspaceId);
  try {
    const report = await reportQuery(workspace, {
      from: "2000-01-01",
      through: iso(world.now() + 24 * HOUR).slice(0, 10),
      timeZone: "UTC",
    })
      .where({ projects: [APP] })
      .groupBy("PROJECT")
      .summary();
    if (report.amountsHidden) return;
    const { byCurrency } = report.amounts;
    return byCurrency.map(({ currency, amounts }) => ({
      currency,
      minor: Math.round(amounts.EARNED ?? 0),
    }));
  } catch (error) {
    if ((error as { statusCode?: unknown }).statusCode === 403) return;
    throw error;
  }
}

export const budgetInvariants = defineInvariants({
  // Twelve seeds have each plan, zone, currency and role at least once.
  runs: 12,
  emulator: (_seed: number, { currency }: InvariantSetting) => ({
    seed: {
      projects: [
        project(SITE, "Site", { timeEstimate: estimate(HOURS) }),
        project(WEEKLY, "Weekly", {
          timeEstimate: { ...estimate(HOURS), resetOption: "WEEKLY" },
        }),
        project(APP, "App", {
          hourlyRate: { amount: RATE, currency },
          budgetEstimate: {
            active: true,
            estimate: CENTS,
            includeExpenses: false,
            type: "MANUAL",
          },
        }),
        project(OTHER, "Other"),
      ],
      entries: [],
    },
  }),
  async setup(world) {
    // The twin has entries of its own, without rates.
    (world.clock.state.entries as unknown[]).splice(0);
    world.outside.answer = ({ headers }) => {
      runOf(world).arrived.push(headers.get("x-budget-alerts-id")!);
      return 200;
    };
    await configure(world);
  },
  steps: [
    {
      name: "the owner logs an entry",
      weight: 4,
      run(world) {
        // Two entries that start together have no recorded order in a report.
        const start =
          world.clock.now() -
          // Half of them in the last days, near the start of the week.
          (4 + world.random.int(world.random.pick([60, 240])!)) * HOUR -
          world.random.int(3600) * 1000;
        return send(world, "POST", "/time-entries", {
          start: iso(start),
          end: iso(start + length(world, start)),
          billable: billable(world),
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
          // Nobody recorded how the owner stops a billable timer.
          billable: false,
          description: "Timer",
          projectId: pickProject(world),
        });
        await world.advance(length(world, world.clock.now()));
        await stop(world);
      },
    },
    {
      name: "the owner changes the length of an entry, and may change it back",
      weight: 2,
      async run(world) {
        const entry = world.random.pick(finished(world));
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
        const entry = world.random.pick(finished(world));
        if (!entry) return;
        const projectId = pickProject(world);
        Object.assign(entry, { projectId });
        world.note(`${entry.id} is on ${projectId}`);
      },
    },
    {
      name: "the owner deletes an entry",
      async run(world) {
        const entry = world.random.pick(finished(world));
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
      name: "an admin saves another time zone for the budgets",
      run(world) {
        runOf(world).zone = world.random.pick(ZONES)!;
        return configure(world);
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
    { kind: "server-error", operation: "projects.list" },
  ],
  async settle(world) {
    // The first hour ends the 15 minutes for which a webhook wins over the report; the job after it is the last word.
    // The receiver can ask the add-on to wait for up to two hours.
    for (let hour = 0; hour < 4; hour++)
      world.note(JSON.stringify(await world.runSchedules()));
  },
  invariants: [
    {
      name: "the page answers in every world",
      check: rows,
    },
  ],
  settled: [
    {
      name: "each time budget counts what Clockify holds in its period",
      async check(world) {
        const page = await rows(world);
        for (const [name, seconds] of [
          ["Site", secondsIn(world, SITE)],
          ["Weekly", secondsIn(world, WEEKLY, weekStarted(world))],
        ] as const) {
          const used = cell(page, name, "time");
          const expected = `${(seconds / 3600).toFixed(1)} h (${Math.floor(seconds / (HOURS * 36))} %)`;
          if (!used.startsWith(expected))
            return `${name} shows "${used}", but Clockify holds ${expected}.`;
        }
      },
    },
    {
      name: "the money budget shows what Clockify reports, or says that Clockify hides it",
      async check(world) {
        const used = cell(await rows(world), "App", "money");
        const amounts = await earned(world);
        if (!amounts)
          return (
            used === "Clockify hides rates from this add-on." ||
            // Without an entry there is nothing to hide.
            (used === "0.00 (0 %)" &&
              !finished(world).some(({ projectId }) => projectId === APP)) ||
            `Clockify refuses the amounts, but the page shows "${used}".`
          );
        const { currency, minor } = amounts[0] ?? {
          currency: undefined,
          minor: 0,
        };
        const money = currency
          ? new Intl.NumberFormat("en", { style: "currency", currency }).format(
              minor / 100,
            )
          : "0.00";
        const expected = `${money} (${Math.floor((minor * 100) / CENTS)} %)`;
        return (
          used.startsWith(expected) ||
          `The page shows "${used}", but Clockify reports ${expected}.`
        );
      },
    },
    {
      name: "each threshold that a time budget is over has an alert",
      async check(world) {
        const page = await rows(world);
        for (const [name, seconds] of [
          ["Site", secondsIn(world, SITE)],
          ["Weekly", secondsIn(world, WEEKLY, weekStarted(world))],
        ] as const)
          for (const percent of THRESHOLDS)
            if (
              seconds * 100 >= HOURS * 3600 * percent &&
              !cell(page, name, "time").includes("already over") &&
              !page.some(
                ([, project, threshold]) =>
                  project === name &&
                  threshold === `${percent} % of the time budget`,
              )
            )
              return `${name} is over ${percent} % without an alert.`;
      },
    },
    {
      name: "the page says of each alert whether the receiver has it, and none arrives twice",
      async check(world) {
        const { arrived } = runOf(world);
        const twice = arrived.find((id, index) => arrived.indexOf(id) < index);
        if (twice) return `The alert ${twice} arrived twice.`;
        const states = (await rows(world))
          .filter(([, , threshold = ""]) => threshold.endsWith(" budget"))
          .map(([, , , , , delivery = ""]) => delivery);
        const count = (start: string) =>
          states.filter((state) => state.startsWith(start)).length;
        const delivered = count("Delivered");
        const unsure = count("Sent, without a confirmation: ");
        const refused = count("Not delivered: The receiver answered HTTP 422.");
        if (delivered + unsure + refused !== states.length)
          return `An alert has no last state: ${states.join(" | ")}`;
        return (
          (delivered <= arrived.length &&
            arrived.length <= delivered + unsure) ||
          `${arrived.length} alerts arrived, but the page says: ${states.join(" | ")}`
        );
      },
    },
  ],
});
