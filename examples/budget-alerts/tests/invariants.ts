/**
 * What the budgets must be right about, checked with checkInvariants of @apet97/clockify-addon-sdk/testing against
 * the Clockify twin. The owner logs, times, moves, deletes and restores entries, an admin changes the time zone of the
 * budgets after they were counted, hours pass and weeks end. The rules read the page and the alerts, and count for
 * themselves from the entries that Clockify holds.
 */
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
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
/** The time budgets, in hours. The one of a week is small, so that a few late entries reach its thresholds. */
const HOURS = { [SITE]: 10, [WEEKLY]: 3 };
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
  /**
   * The start of the first week in this zone that the add-on knew while it had no time: each threshold that it reaches
   * raises an alert. Undefined when the recompute that takes the zone failed, so nobody knows when a later one does.
   */
  since: number | undefined;
  readonly deleted: string[];
  readonly arrived: string[];
}
const runs = new WeakMap<object, Run>();
function runOf(world: InvariantWorld): Run {
  const known = runs.get(world.clock);
  if (known) return known;
  const made: Run = {
    zone: "UTC",
    since: undefined,
    deleted: [],
    arrived: [],
  };
  runs.set(world.clock, made);
  return made;
}

const entriesOf = (world: InvariantWorld) =>
  world.clock.state.entries as readonly TwinEntry[];
const finished = (world: InvariantWorld) =>
  entriesOf(world).filter((entry) => entry.timeInterval.end);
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

/** Save the settings, and return whether the recompute that the save starts succeeded. */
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
  if (!recompute.subjectId) return false;
  return (await world.finished(recompute.subjectId)) === "succeeded";
}

const QUARTER = 15 * MINUTE;
/** Whether a week begins at an instant in the zone: a local midnight on the workspace's first day. */
function weekBegins(world: InvariantWorld) {
  const format = new Intl.DateTimeFormat("en-GB", {
    timeZone: runOf(world).zone,
    weekday: "long",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return (at: number) => {
    const parts = new Map(
      format.formatToParts(at).map(({ type, value }) => [type, value]),
    );
    return (
      parts.get("weekday")?.toUpperCase() ===
        world.setting.workspaceWeekStart &&
      parts.get("hour") === "00" &&
      parts.get("minute") === "00"
    );
  };
}

/** The instant the current week began in the zone. */
function weekStarted(world: InvariantWorld) {
  const begins = weekBegins(world);
  let at = Math.floor(world.now() / QUARTER) * QUARTER;
  while (!begins(at)) at -= QUARTER;
  return at;
}

/** The instant the next week begins. A week in which the clocks change is an hour longer or shorter than seven days. */
function weekAfter(world: InvariantWorld, week: number) {
  const begins = weekBegins(world);
  let at = week + 6 * 24 * HOUR;
  while (!begins(at)) at += QUARTER;
  return at;
}

const secondsIn = (
  world: InvariantWorld,
  projectId: string,
  since = Number.NEGATIVE_INFINITY,
  until = Number.POSITIVE_INFINITY,
) =>
  finished(world)
    .filter(
      (entry) =>
        entry.projectId === projectId &&
        Date.parse(entry.timeInterval.start) >= since &&
        Date.parse(entry.timeInterval.start) < until &&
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
        project(SITE, "Site", { timeEstimate: estimate(HOURS[SITE]) }),
        project(WEEKLY, "Weekly", {
          timeEstimate: {
            ...estimate(HOURS[WEEKLY]),
            resetOption: "WEEKLY",
          },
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
    const entries = world.clock.state.entries as { id: string }[];
    entries.splice(
      0,
      Infinity,
      ...entries.filter(({ id }) => world.everyday(id)),
    );
    world.outside.answer = ({ headers }) => {
      runOf(world).arrived.push(headers.get("x-budget-alerts-id")!);
      return 200;
    };
    await configure(world);
    runOf(world).since = weekStarted(world);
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
      name: "an admin saves another time zone for the budgets",
      async run(world) {
        const run = runOf(world);
        const { zone } = run;
        run.zone = world.random.pick(ZONES)!;
        const recomputed = await configure(world);
        if (run.zone !== zone)
          run.since = recomputed
            ? weekAfter(world, weekStarted(world))
            : undefined;
      },
    },
    {
      name: "an hour passes",
      async run(world) {
        world.note(JSON.stringify(await world.runSchedules()));
      },
    },
    {
      // The entries that the owner logs after this are mostly in the week that ended.
      name: "the week ends",
      run: (world) =>
        world.advance(
          weekAfter(world, weekStarted(world)) -
            world.now() +
            world.random.int(HOUR),
        ),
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
    // The receiver can ask the add-on to wait for up to two hours.
    for (let hour = 0; hour < 4; hour++)
      world.note(JSON.stringify(await world.runSchedules()));
  },
  invariants: [
    {
      name: "the page answers in every world",
      async check(world) {
        world.compared((await rows(world)).length, "a budget on the page");
      },
    },
  ],
  settled: [
    {
      name: "each time budget counts what Clockify holds in its period",
      delivered: true,
      async check(world) {
        const page = await rows(world);
        for (const [name, hours, seconds] of [
          ["Site", HOURS[SITE], secondsIn(world, SITE)],
          [
            "Weekly",
            HOURS[WEEKLY],
            secondsIn(world, WEEKLY, weekStarted(world)),
          ],
        ] as const) {
          world.compared(
            Number(seconds > 0),
            "a finished entry on a project with a time budget",
          );
          const used = cell(page, name, "time");
          const expected = `${(seconds / 3600).toFixed(1)} h (${Math.floor(seconds / (hours * 36))} %)`;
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
        world.compared(
          amounts.length,
          "a billable entry on the project with the money budget",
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
      delivered: true,
      async check(world) {
        const page = await rows(world);
        for (const [name, hours, seconds] of [
          ["Site", HOURS[SITE], secondsIn(world, SITE)],
          [
            "Weekly",
            HOURS[WEEKLY],
            secondsIn(world, WEEKLY, weekStarted(world)),
          ],
        ] as const)
          for (const percent of THRESHOLDS) {
            const over = seconds * 100 >= hours * 3600 * percent;
            world.compared(
              Number(over),
              "a project whose time is over a threshold of its budget",
            );
            if (
              over &&
              !cell(page, name, "time").includes("already over") &&
              !page.some(
                ([, project, threshold]) =>
                  project === name &&
                  threshold === `${percent} % of the time budget`,
              )
            )
              return `${name} is over ${percent} % without an alert.`;
          }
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
        world.compared(states.length, "an alert on the page");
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
    {
      name: "each week that reached a threshold has its alert, also for time that came after its end",
      async check(world) {
        const { since } = runOf(world);
        if (since === undefined) return;
        const alerts = await world.db.run(
          sql(
            "SELECT percent, period_start FROM alerts WHERE workspace_id = ? AND project_id = ?",
            [world.workspaceId, WEEKLY],
          ),
        );
        const raised = new Set(
          alerts.map(
            ({ percent, period_start }) =>
              `${percent} % from ${iso(Number(period_start))}`,
          ),
        );
        let week = since;
        while (week <= world.now()) {
          const next = weekAfter(world, week);
          const seconds = secondsIn(world, WEEKLY, week, next);
          for (const percent of THRESHOLDS) {
            const alert = `${percent} % from ${iso(week)}`;
            const over = seconds * 100 >= HOURS[WEEKLY] * 3600 * percent;
            world.compared(
              Number(over),
              "a week whose time is over a threshold of its budget",
            );
            if (over && !raised.has(alert))
              return `Weekly has ${(seconds / 3600).toFixed(1)} h, but no alert of ${alert}.`;
          }
          week = next;
        }
      },
    },
  ],
});
