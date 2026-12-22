import { createHmac } from "node:crypto";
import {
  defineInvariants,
  type InvariantWorld,
  type OutsideCall,
} from "@apet97/clockify-addon-sdk/testing";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** How many days after its end a month still counts time that is saved late. */
const LATE_DAYS = 7;
const PROJECTS = ["000000000000000000000a03", "000000000000000000000a01"];
const PERCENTS = [50, 80, 100];
const SECRET = "a signing secret with 32 characters or more";

interface TwinEntry {
  readonly projectId?: string | null;
  readonly type?: string | null;
  readonly timeInterval: {
    readonly start: string;
    readonly end?: string | null;
  };
}
interface Limit {
  readonly hours: number;
  readonly savedAt: number;
}

/** What a run did: the limits, what the last check saw, and each message that is due, by month, project and percent. */
interface Done {
  readonly limits: Map<string, Limit>;
  checkedAt: number;
  /** The time of each month and project at the last check, in milliseconds. */
  seen: Map<string, number>;
  readonly due: Map<string, string>;
  /** The messages that the receiver has. */
  readonly taken: OutsideCall[];
  /** Whether the receiver takes each message and answers with an error. */
  lost: boolean;
  /** The status with which the receiver refuses each message, if it does. */
  refuses: number | undefined;
}
const runs = new WeakMap<object, Done>();
function done(world: InvariantWorld): Done {
  let state = runs.get(world.clock);
  if (!state)
    runs.set(
      world.clock,
      (state = {
        limits: new Map(),
        checkedAt: 0,
        seen: new Map(),
        due: new Map(),
        taken: [],
        lost: false,
        refuses: undefined,
      }),
    );
  return state;
}

/** The calendar day of an instant in the zone of the settings, worked out here and not by the add-on. */
const dayOf = (instant: number, timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone }).format(instant);
const monthOf = (instant: number, timeZone: string) =>
  dayOf(instant, timeZone).slice(0, 7);

async function act(world: InvariantWorld, path: string, body: object) {
  const response = await world.action(path, body);
  if (!response.ok)
    throw new Error(
      `${path} answered ${response.status}: ${await response.text()}`,
    );
}

const configure = (world: InvariantWorld) =>
  act(world, "/actions/configure", {
    percents: PERCENTS.join(", "),
    destination: "https://hooks.example.com/clockify",
    secret: SECRET,
    timeZone: world.setting.timeZone,
  });

/** Set the limit of a project. 0 hours removes it. */
async function setLimit(world: InvariantWorld, project: string, hours: number) {
  await act(world, "/actions/limit", { project, hours });
  const { limits } = done(world);
  if (hours) limits.set(project, { hours, savedAt: world.now() });
  else limits.delete(project);
}

/** The time of a project in a month, from Clockify's own entries, in milliseconds. */
function timeIn(world: InvariantWorld, month: string, project: string) {
  let used = 0;
  for (const entry of world.clock.state.entries as TwinEntry[]) {
    const { start, end } = entry.timeInterval;
    if (entry.projectId !== project || !end) continue;
    if ((entry.type ?? "REGULAR") !== "REGULAR") continue;
    if (monthOf(Date.parse(start), world.setting.timeZone) !== month) continue;
    used += Date.parse(end) - Date.parse(start);
  }
  return used;
}

/** Run the hourly check, then note which messages are due. */
async function check(world: InvariantWorld) {
  await world.runSchedules();
  const { limits, checkedAt, seen, due } = done(world);
  if (!limits.size) return;
  const now = world.now();
  const today = dayOf(now, world.setting.timeZone);
  const month = today.slice(0, 7);
  const late = new Date(Date.parse(today) - LATE_DAYS * DAY);
  const saw = new Map<string, number>();
  for (const period of new Set([late.toISOString().slice(0, 7), month]))
    for (const [project, { hours, savedAt }] of limits) {
      const key = `${period} ${project}`;
      const time = timeIn(world, period, project);
      saw.set(key, time);
      // A month that has ended counts again when it has more time, or when its limit is newer than the last check.
      const more = time > (seen.get(key) ?? Infinity);
      const newer =
        savedAt > checkedAt &&
        monthOf(savedAt, world.setting.timeZone) === period;
      if (period !== month && !more && !newer) continue;
      for (const percent of PERCENTS)
        if (
          time * 100 >= hours * HOUR * percent &&
          !due.has(`${key} ${percent}`)
        )
          due.set(`${key} ${percent}`, `${time / HOUR} of ${hours} hours`);
    }
  Object.assign(done(world), { checkedAt: now, seen: saw });
}

/** Clockify keeps the start and the end of an entry in whole seconds. */
const iso = (at: number) =>
  new Date(Math.floor(at / 1000) * 1000).toISOString();

/** A person saves an entry of some hours that starts at an instant. */
async function logTime(
  world: InvariantWorld,
  start: number,
  hours: number,
  project = world.random.pick(PROJECTS)!,
) {
  const response = await world.userFetch()(
    new Request(
      `${world.clock.url}/workspaces/${world.workspaceId}/time-entries`,
      {
        method: "POST",
        headers: { "x-api-key": "local", "content-type": "application/json" },
        body: JSON.stringify({
          start: iso(start),
          end: iso(start + hours * HOUR),
          description: "Work",
          projectId: project,
        }),
      },
    ),
  );
  if (!response.ok)
    throw new Error(`Saving an entry returned ${response.status}.`);
}

/** Wait until the month has 30 minutes left, so that the next check runs in the next month. */
async function toMonthEnd(world: InvariantWorld) {
  const half = HOUR / 2;
  const month = monthOf(world.now(), world.setting.timeZone);
  let end = Math.ceil(world.now() / half) * half;
  while (monthOf(end, world.setting.timeZone) === month) end += half;
  await world.advance(Math.max(0, end - half - world.now()));
}

const messages = (world: InvariantWorld) =>
  done(world).taken.map(({ headers, body }) => {
    const { threshold, month, project, hours, limitHours } = JSON.parse(
      body,
    ) as {
      threshold: number;
      month: string;
      project: { id: string };
      hours: number;
      limitHours: number;
    };
    return {
      id: headers.get("idempotency-key"),
      signature: headers.get("x-alert-signature") ?? "",
      body,
      text: `${month} ${project.id} ${threshold}: ${hours} of ${limitHours} hours`,
    };
  });

export const invariants = defineInvariants({
  runs: 6,
  length: 8,
  // Every second run starts on the first day of a month, where the zones disagree about the month.
  emulator: (seed) => (seed % 2 ? { now: "2026-07-01T09:00:00.000Z" } : {}),
  async setup(world) {
    const state = done(world);
    world.outside.answer = (call) => {
      if (state.refuses) return state.refuses;
      state.taken.push(call);
      return state.lost ? 503 : 200;
    };
    await configure(world);
    // An entry of 3 hours reaches 50 % of the first limit exactly.
    await setLimit(world, PROJECTS[0]!, 6);
    await setLimit(world, PROJECTS[1]!, 7.5);
  },
  invariants: [
    {
      name: "each threshold that is reached sends one message in a month",
      description:
        "After an hourly check, each threshold that the hours of a project have reached in the month has exactly one message, with these hours and the limit. Time that is saved after the last check of a month, up to 7 days late, counts too. The same holds after a crash, a changed limit or a receiver that fails. No other threshold has a message, and a project without a limit has none.",
      check(world) {
        const sent = messages(world)
          .map(({ text }) => text)
          .sort()
          .join(", ");
        const wanted = [...done(world).due]
          .map(([key, hours]) => `${key}: ${hours}`)
          .sort()
          .join(", ");
        if (sent !== wanted) return `Sent [${sent}], due [${wanted}].`;
      },
    },
    {
      name: "each message is signed and has its own ID",
      description:
        "The signature is the HMAC-SHA256 of the time and the body, with the secret that the admin typed.",
      check(world) {
        const all = messages(world);
        if (new Set(all.map(({ id }) => id)).size !== all.length)
          return "Two messages have one ID.";
        for (const { signature, body } of all) {
          const time = /^t=(\d+),/.exec(signature)?.[1];
          const mac = createHmac("sha256", SECRET)
            .update(`${time}.${body}`)
            .digest("hex");
          if (signature !== `t=${time},v1=${mac}`)
            return `A message has the signature "${signature}".`;
        }
      },
    },
    {
      name: "the page shows each limit as the admin set it",
      description: "A limit can have a fraction, such as 7.5 hours.",
      async check(world) {
        const page = await world.clock.sendComponent("/components/alerts");
        const table = /Limits for each month.*?<\/table>/s.exec(
          await page.text(),
        )?.[0];
        const shown = [...(table ?? "").matchAll(/<td[^>]*>([\d.]+)<\/td>/g)]
          .map(([, hours]) => Number(hours))
          .sort();
        const wanted = [...done(world).limits.values()]
          .map(({ hours }) => hours)
          .sort();
        if (shown.join() !== wanted.join())
          return `The page shows [${shown.join()}], set are [${wanted.join()}].`;
      },
    },
  ],
  steps: [
    {
      name: "a person logs time and the check runs",
      weight: 4,
      async run(world) {
        const hours = world.random.pick([1, 3, 5])!;
        const start =
          (Math.floor(world.now() / HOUR) -
            hours -
            world.random.int(world.random.pick([10, 72])!)) *
          HOUR;
        await logTime(world, start, hours);
        await check(world);
      },
    },
    {
      name: "a person logs time after the last check of a month",
      weight: 3,
      async run(world) {
        await toMonthEnd(world);
        const minute = Math.floor(world.now() / 60_000) * 60_000;
        await logTime(world, minute - 6 * HOUR, 6);
        await check(world);
      },
    },
    {
      name: "a person logs time two days after the end of its month",
      weight: 2,
      async run(world) {
        await toMonthEnd(world);
        await check(world);
        await world.advance(2 * DAY);
        const hour = Math.floor(world.now() / HOUR) * HOUR;
        await logTime(world, hour - 3 * DAY, 6);
        await check(world);
      },
    },
    {
      name: "an admin lowers a limit after the month has ended",
      async run(world) {
        const project = world.random.pick(PROJECTS)!;
        await setLimit(world, project, 100);
        await toMonthEnd(world);
        await world.advance(2 * DAY);
        await logTime(world, world.now() - DAY, 5, project);
        await check(world);
        await toMonthEnd(world);
        await check(world);
        await setLimit(world, project, 5);
        await check(world);
      },
    },
    {
      name: "an admin changes a limit",
      weight: 2,
      async run(world) {
        const project = world.random.pick(PROJECTS)!;
        // Also a limit that the hours reach exactly, and in the last minutes of a month.
        if (world.random.chance(0.3)) await toMonthEnd(world);
        const month = monthOf(world.now(), world.setting.timeZone);
        const exact = timeIn(world, month, project) / HOUR;
        await setLimit(world, project, world.random.pick([7.5, 20, exact])!);
        await check(world);
      },
    },
    {
      name: "an admin removes a limit",
      async run(world) {
        await setLimit(world, world.random.pick(PROJECTS)!, 0);
        await check(world);
      },
    },
    {
      name: "the receiver starts to lose its answers, or answers again",
      weight: 2,
      run(world) {
        const state = done(world);
        state.lost = !state.lost;
      },
    },
    {
      name: "the receiver is busy, or its address is wrong until an admin saves it again",
      weight: 2,
      async run(world) {
        const state = done(world);
        state.refuses = world.random.pick([429, 404])!;
        await logTime(world, world.now() - 6 * HOUR, 6);
        await check(world);
        if (state.refuses === 404) await configure(world);
        state.refuses = undefined;
        // The message that was refused goes after those that were not tried yet.
        await check(world);
        await check(world);
      },
    },
    {
      name: "the process dies and starts again",
      run: (world) => world.restart({ crash: true, laterMs: 5 * 60_000 }),
    },
  ],
});
