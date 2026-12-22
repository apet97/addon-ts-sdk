/**
 * What the weekly reports must be right about, checked with checkInvariants of @apet97/clockify-addon-sdk/testing
 * against the Clockify twin. The owner logs time around the change of the week, an admin saves the settings again with
 * another day and time zone, and days pass. The add-on keeps each report as Clockify had the week when the job read
 * it, so a rule compares a report when the page first shows it.
 */
import {
  defineInvariants,
  type InvariantSetting,
  type InvariantWorld,
} from "@apet97/clockify-addon-sdk/testing";

const HOUR = 3_600_000;
const HALF_HOUR = HOUR / 2;
const DAY = 24 * HOUR;
const SITE = "00000000000000000000a001";
const APP = "00000000000000000000a002";
const NAMES: Readonly<Record<string, string>> = {
  [SITE]: "Site",
  [APP]: "App",
};
/** In minor units each hour. Even, so half an hour is a whole number of them. */
const RATE = 5_000;
/** Zones whose midnight is a full hour in UTC, so that no half hour of the steps crosses the change of a week. */
const ZONES = ["UTC", "Asia/Tokyo", "America/New_York"] as const;
const SEND_DAYS = ["Monday", "Thursday", "Sunday"] as const;

interface TwinEntry {
  readonly projectId?: string | null;
  readonly billable?: boolean;
  readonly timeInterval: {
    readonly start: string;
    readonly end?: string | null;
  };
}

const iso = (at: number) => new Date(at).toISOString();
const entriesOf = (world: InvariantWorld) =>
  world.clock.state.entries as readonly TwinEntry[];
const project = (id: string) => ({
  id,
  name: NAMES[id],
  clientId: "",
  billable: true,
  public: true,
  archived: false,
  color: "#03a9f4",
  template: false,
});

/** Half an hour of work each third hour of the two weeks before the run, on and off a project, billable and not. */
function seeded({ now, currency }: InvariantSetting) {
  const money = (amount: number) => ({ amount, currency });
  const last = Math.floor(Date.parse(now) / HOUR) * HOUR;
  return Array.from({ length: 2 * 7 * 8 }, (_, index) => {
    const start = last - (index + 1) * 3 * HOUR;
    return {
      id: (0xe00 + index).toString(16).padStart(24, "0"),
      description: "Work",
      projectId: [SITE, APP, null][index % 3],
      taskId: null,
      tagIds: [],
      billable: index % 4 !== 0,
      type: "REGULAR",
      isLocked: false,
      hourlyRate: money(index % 4 === 0 ? 0 : RATE),
      costRate: money(0),
      timeInterval: {
        start: iso(start),
        end: iso(start + HALF_HOUR),
        duration: "PT30M",
      },
    };
  });
}

/** The zone of the settings, the weeks whose report the rule has compared, and the text of each week that arrived. */
interface Run {
  zone: (typeof ZONES)[number];
  readonly compared: Set<string>;
  readonly arrived: Map<string, string>;
}
const runs = new WeakMap<object, Run>();
function runOf(world: InvariantWorld): Run {
  const known = runs.get(world.clock);
  if (known) return known;
  const made: Run = { zone: "UTC", compared: new Set(), arrived: new Map() };
  runs.set(world.clock, made);
  return made;
}

async function save(world: InvariantWorld) {
  const day = world.random.pick(SEND_DAYS)!;
  const { zone } = runOf(world);
  const saved = await world.action("/actions/save", {
    destination: "https://hooks.example.com/weekly-report",
    day,
    hour: 9,
    timeZone: zone,
    projects: "",
  });
  if (saved.status !== 200)
    throw new Error(
      `The settings answered ${saved.status}: ${await saved.text()}`,
    );
  world.note(`reports each ${day} in ${zone}`);
}

/** The cells of each table row of the page. */
async function rows(world: InvariantWorld) {
  const response = await world.clock.sendComponent("/components/reports");
  const html = await response.text();
  if (response.status !== 200)
    throw new Error(`The page returned ${response.status}: ${html}`);
  return [...html.matchAll(/<tr>([^]*?)<\/tr>/g)].map(([, row]) =>
    [...row!.matchAll(/<t[hd][^>]*>([^<]*)<\/t[hd]>/g)].map(
      ([, cell]) => cell!,
    ),
  );
}

const WEEK = /^(\d{4}-\d\d-\d\d) to (\d{4}-\d\d-\d\d) \(([^)]+)\)$/;

/** The local day of an instant. */
const dayIn = (at: number, timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone }).format(at);

const hours = (entries: readonly TwinEntry[]) => {
  const ms = entries.reduce(
    (sum, { timeInterval: { start, end } }) =>
      sum + (end ? Date.parse(end) - Date.parse(start) : 0),
    0,
  );
  return `${(ms / HOUR).toFixed(2)} h`;
};
const billable = (entries: readonly TwinEntry[]) =>
  entries.filter((entry) => entry.billable);
function money(entries: readonly TwinEntry[], currency: string) {
  const minor = (billable(entries).length * RATE) / 2;
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(
    minor / 100,
  );
}

export const reportInvariants = defineInvariants({
  // Twelve seeds have each plan, zone, currency and role at least once.
  runs: 12,
  emulator: (_seed: number, drawn: InvariantSetting) => ({
    seed: { projects: [project(SITE), project(APP)], entries: seeded(drawn) },
  }),
  async setup(world) {
    // The twin has entries of its own, without rates.
    const entries = world.clock.state.entries as {
      id: string;
      description?: string;
    }[];
    entries.splice(
      0,
      Infinity,
      ...entries.filter(
        ({ id, description }) => description === "Work" || world.everyday(id),
      ),
    );
    world.outside.answer = ({ body }) => {
      const { week } = JSON.parse(body) as { week: { firstDay: string } };
      const { arrived } = runOf(world);
      // The receiver refuses a second text for a week.
      if ((arrived.get(week.firstDay) ?? body) !== body) return 409;
      arrived.set(week.firstDay, body);
      return 200;
    };
    await save(world);
  },
  steps: [
    {
      name: "a day passes",
      weight: 4,
      async run(world) {
        await world.advance(DAY - HOUR);
        world.note(JSON.stringify(await world.runSchedules()));
      },
    },
    {
      name: "an hour passes",
      async run(world) {
        world.note(JSON.stringify(await world.runSchedules()));
      },
    },
    {
      name: "an admin saves another day and time zone",
      run(world) {
        runOf(world).zone = world.random.pick(ZONES)!;
        return save(world);
      },
    },
    {
      name: "the owner deletes a day of entries",
      run(world) {
        const day = iso(world.clock.now() - DAY * world.random.int(5)).slice(
          0,
          10,
        );
        const kept = entriesOf(world).filter(
          (entry) => !entry.timeInterval.start.startsWith(day),
        );
        (world.clock.state.entries as TwinEntry[]).splice(0, Infinity, ...kept);
        world.note(`deleted ${day}`);
      },
    },
    {
      name: "the add-on's process restarts",
      run: (world) => world.restart({ crash: world.random.chance(0.5) }),
    },
  ],
  faults: [
    { kind: "clockify-429", operation: "reports.detailed", retryAfter: 0 },
    { kind: "server-error", operation: "reports.detailed" },
    { kind: "server-error", operation: "projects.list" },
    { kind: "server-error", operation: "users.list" },
  ],
  async settle(world) {
    // The second run repeats a build that a fault of the last step ended. The receiver can ask the add-on to wait for
    // up to two hours.
    for (let hour = 0; hour < 4; hour++)
      world.note(JSON.stringify(await world.runSchedules()));
  },
  invariants: [
    {
      name: "a new report says what Clockify holds in its week",
      async check(world) {
        const { compared } = runOf(world);
        const page = await rows(world);
        for (const [week = "", status, time, billed, amount] of page) {
          const [, first, last, zone] = WEEK.exec(week) ?? [];
          if (!first || !last || !zone || status !== "Ready") continue;
          if (compared.has(first)) continue;
          compared.add(first);
          const held = entriesOf(world).filter(({ timeInterval }) => {
            const day = dayIn(Date.parse(timeInterval.start), zone);
            return day >= first && day <= last;
          });
          world.compared(
            held.length,
            "an entry in a week whose report is ready",
          );
          const { currency } = world.setting;
          const expected = [
            hours(held),
            hours(billable(held)),
            money(held, currency),
          ];
          // Clockify gives a plan without billable rates no amount, and reports no billable time beside it. An owner
          // and an admin get the amounts on each other plan.
          if (
            amount === "Hidden from the add-on" &&
            world.setting.plan === "FREE"
          ) {
            if (time !== expected[0])
              return `${week} shows ${time}, but Clockify holds ${expected[0]}.`;
            continue;
          }
          // A week without a billable entry shows no currency.
          const shown = amount === "0" ? money([], currency) : amount;
          if ([time, billed, shown].join() !== expected.join())
            return `${week} shows ${time}, ${billed}, ${amount}, but Clockify holds ${expected.join(", ")}.`;
          // The page lists the lines of the newest report only.
          if (page.find(([cell = ""]) => WEEK.test(cell))?.[0] !== week)
            continue;
          for (const [name, projectId] of [
            ["Site", SITE],
            ["App", APP],
            ["Without project", null],
          ] as const) {
            const own = held.filter(
              (entry) => (entry.projectId ?? null) === projectId,
            );
            const line = page.find(([cell]) => cell === name);
            const wanted = own.length
              ? [name, hours(own), hours(billable(own)), money(own, currency)]
              : undefined;
            if (line?.join() !== wanted?.join())
              return `${week}: the line ${line?.join(", ")} should be ${wanted?.join(", ")}.`;
          }
        }
      },
    },
    {
      name: "a report covers one week from the workspace's first day",
      async check(world) {
        for (const [cell = ""] of await rows(world)) {
          const [, first, last] = WEEK.exec(cell) ?? [];
          if (!first || !last) continue;
          world.compared(1, "a report on the page");
          const weekday = new Date(first)
            .toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" })
            .toUpperCase();
          if (
            weekday !== world.setting.workspaceWeekStart ||
            Date.parse(last) - Date.parse(first) !== 6 * DAY
          )
            return `${cell} starts on ${weekday}, but the week of the workspace starts on ${world.setting.workspaceWeekStart}.`;
        }
      },
    },
  ],
  settled: [
    {
      name: "the page shows a report of one of the last two weeks, or why it has none",
      async check(world) {
        const newest = (await rows(world)).find(([cell = ""]) =>
          WEEK.test(cell),
        );
        if (!newest) return "The page has no report.";
        world.compared(1, "a report on the page");
        const [week = "", status = ""] = newest;
        const last = WEEK.exec(week)?.[2];
        if (!last || Date.parse(last) < world.now() - 15 * DAY)
          return `The newest report is ${newest.join(", ")}.`;
        if (status !== "Ready" && !status.startsWith("Clockify refused"))
          return `The newest report ends as "${status}".`;
      },
    },
    {
      name: "the receiver has each delivered report, and the page says why it does not have another one",
      async check(world) {
        const { arrived } = runOf(world);
        for (const [week = "", status, , , , delivery = ""] of await rows(
          world,
        )) {
          const first = WEEK.exec(week)?.[1];
          if (!first || status !== "Ready") continue;
          world.compared(1, "a report on the page");
          if (delivery.startsWith("Delivered") && !arrived.has(first))
            return `${week} is "${delivery}", but it did not arrive.`;
          if (
            !/^(Delivered|Not delivered\. The receiver answered HTTP (422|503)|Not delivered\. The receiver did not answer)/.test(
              delivery,
            )
          )
            return `${week} ends as "${delivery}".`;
        }
      },
    },
  ],
});
