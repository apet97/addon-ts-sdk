import {
  defineInvariants,
  type InvariantWorld,
} from "@apet97/clockify-addon-sdk/testing";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";

const HOUR = 3_600_000;
const PROJECT = "000000000000000000000a03";
const PERCENTS = [50, 80, 100];

interface TwinEntry {
  readonly projectId?: string | null;
  readonly type?: string | null;
  readonly timeInterval: {
    readonly start: string;
    readonly end?: string | null;
  };
}

/** What a run did: the limit, and each threshold that a check found reached, as "month percent". */
interface Done {
  hours: number;
  /** Whether the receiver takes each message and answers with an error. */
  lost: boolean;
  readonly due: Set<string>;
}
const runs = new WeakMap<object, Done>();
function done(world: InvariantWorld): Done {
  let state = runs.get(world.clock);
  // An entry of 3 hours reaches 50 % of this limit exactly.
  if (!state)
    runs.set(world.clock, (state = { hours: 6, lost: false, due: new Set() }));
  return state;
}

/** The month of an instant in the zone of the settings, worked out here and not by the add-on. */
const monthOf = (instant: number, timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone }).format(instant).slice(0, 7);

async function act(world: InvariantWorld, path: string, body: object) {
  const response = await world.action(path, body);
  if (!response.ok)
    throw new Error(
      `${path} answered ${response.status}: ${await response.text()}`,
    );
}

const setLimit = async (world: InvariantWorld, hours: number) => {
  await act(world, "/actions/limit", { project: PROJECT, hours });
  done(world).hours = hours;
};

/** The hours of the project this month, from Clockify's own entries. */
function hoursNow(world: InvariantWorld) {
  const month = monthOf(world.now(), world.timeZone);
  let used = 0;
  for (const entry of world.clock.state.entries as TwinEntry[]) {
    const { start, end } = entry.timeInterval;
    if (entry.projectId !== PROJECT || !end) continue;
    if ((entry.type ?? "REGULAR") !== "REGULAR") continue;
    if (monthOf(Date.parse(start), world.timeZone) !== month) continue;
    used += Date.parse(end) - Date.parse(start);
  }
  return { month, hours: used / HOUR };
}

/** Run the hourly check, then note which thresholds are reached. */
async function check(world: InvariantWorld) {
  await world.runSchedules();
  // The delivery job has no subject before the first alert.
  const [alerts] = await world.db.run(
    sql("SELECT COUNT(*) AS n FROM alerts WHERE workspace_id = ?", [
      world.workspaceId,
    ]),
  );
  if (Number(alerts?.n)) await world.finished("alerts");
  const { month, hours } = hoursNow(world);
  for (const percent of PERCENTS)
    if (hours * 100 >= done(world).hours * percent)
      done(world).due.add(`${month} ${percent}`);
}

const messages = (world: InvariantWorld) =>
  world.outside.calls.map(({ headers, body }) => {
    const { threshold, month } = JSON.parse(body) as {
      threshold: number;
      month: string;
    };
    return {
      id: headers.get("x-alert-id"),
      signature: headers.get("x-alert-signature"),
      due: `${month} ${threshold}`,
    };
  });

export const invariants = defineInvariants({
  runs: 6,
  length: 7,
  // Every second run starts on the first day of a month, where the zones disagree about the month.
  emulator: (seed) => (seed % 2 ? { now: "2026-07-01T09:00:00.000Z" } : {}),
  async setup(world) {
    await act(world, "/actions/configure", {
      percents: PERCENTS.join(", "),
      destination: "https://hooks.example.com/clockify",
      timeZone: world.timeZone,
    });
    await setLimit(world, done(world).hours);
  },
  invariants: [
    {
      name: "each threshold that is reached sends one message in a month",
      description:
        "After an hourly check, each threshold that the hours of the month have reached has exactly one message, also after a crash, a changed limit or a receiver that fails. No other threshold has one.",
      check(world) {
        const sent = messages(world)
          .map(({ due }) => due)
          .sort()
          .join(", ");
        const wanted = [...done(world).due].sort().join(", ");
        if (sent !== wanted) return `Sent [${sent}], due [${wanted}].`;
      },
    },
    {
      name: "each message is signed and has its own ID",
      check(world) {
        const all = messages(world);
        if (new Set(all.map(({ id }) => id)).size !== all.length)
          return "Two messages have one ID.";
        if (
          !all.every(({ signature }) =>
            /^t=\d+,v1=[0-9a-f]{64}$/.test(signature ?? ""),
          )
        )
          return "A message has no signature.";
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
        const response = await world.userFetch()(
          new Request(
            `${world.clock.url}/workspaces/${world.workspaceId}/time-entries`,
            {
              method: "POST",
              headers: {
                "x-api-key": "local",
                "content-type": "application/json",
              },
              body: JSON.stringify({
                start: new Date(start).toISOString(),
                end: new Date(start + hours * HOUR).toISOString(),
                description: "Work",
                projectId: PROJECT,
              }),
            },
          ),
        );
        if (!response.ok)
          throw new Error(`Saving an entry returned ${response.status}.`);
        await check(world);
      },
    },
    {
      name: "the check runs again",
      run: check,
    },
    {
      name: "an admin changes the limit",
      async run(world) {
        // Also a limit that the hours reach exactly.
        const { hours } = hoursNow(world);
        await setLimit(world, world.random.pick([6, 20, hours || 10])!);
        await check(world);
      },
    },
    {
      name: "the receiver starts to lose its answers, or answers again",
      weight: 2,
      run(world) {
        const state = done(world);
        state.lost = !state.lost;
        const { lost } = state;
        world.outside.answer = () =>
          new Response(null, { status: lost ? 503 : 200 });
      },
    },
    {
      name: "the process dies and starts again",
      run: (world) => world.restart({ crash: true, laterMs: 5 * 60_000 }),
    },
  ],
});
