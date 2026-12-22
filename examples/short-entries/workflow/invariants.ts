import {
  defineInvariants,
  type InvariantWorld,
} from "@apet97/clockify-addon-sdk/testing";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";

const MINUTE = 60_000;
const DEFAULT_MINIMUM = 5;

interface TwinEntry {
  readonly id: string;
  readonly userId: string;
  readonly workspaceId: string;
  readonly timeInterval: {
    readonly start: string;
    readonly end?: string | null;
  };
}

/** What the steps did in one run: the minimum the admin set, the entries users saved, and those from before. */
const runs = new WeakMap<
  object,
  { minimum: number; touched: Set<string>; before: Set<string> }
>();
function run(world: InvariantWorld) {
  let state = runs.get(world.clock);
  if (!state)
    runs.set(
      world.clock,
      (state = {
        minimum: DEFAULT_MINIMUM,
        touched: new Set(),
        before: new Set(),
      }),
    );
  return state;
}

const secondsOf = ({ timeInterval: { start, end } }: TwinEntry) =>
  Math.max(0, Math.round((Date.parse(end!) - Date.parse(start)) / 1000));

function twin(world: InvariantWorld): Map<string, TwinEntry> {
  return new Map(
    (world.clock.state.entries as TwinEntry[])
      .filter((entry) => entry.workspaceId === world.workspaceId)
      .map((entry) => [entry.id, entry]),
  );
}

/** The entries the page lists for the minimum the admin last set. */
async function listed(world: InvariantWorld) {
  const rows = await world.db.run(
    sql(
      "SELECT entry_id, seconds FROM entry_lengths WHERE workspace_id = ? AND seconds < ?",
      [world.workspaceId, run(world).minimum * 60],
    ),
  );
  return rows.map((row) => ({
    id: String(row.entry_id),
    seconds: Number(row.seconds),
  }));
}

async function send(
  world: InvariantWorld,
  userId: string,
  method: string,
  path: string,
  body?: unknown,
) {
  const response = await world.userFetch(userId)(
    new Request(`${world.clock.url}/workspaces/${world.workspaceId}${path}`, {
      method,
      headers: { "x-api-key": "local", "content-type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    }),
  );
  if (!response.ok)
    throw new Error(`${method} ${path} returned ${response.status}.`);
  return response;
}

/** A change that people make in Clockify's own pages, where the public API has no request for it. */
async function act(
  world: InvariantWorld,
  change: "timeEntries.restore" | "timeEntries.split",
  timeEntryId: string,
) {
  const clock = world.clock as unknown as {
    act(change: string, input: { timeEntryId: string }): Promise<unknown>;
  };
  await clock.act(change, { timeEntryId });
}

/** Durations around the minimum, so both sides of the boundary come up often. */
function minutes(world: InvariantWorld) {
  return world.random.pick([1, 2, 4, 5, 6, 10, 30, 90])!;
}

function finishedTouched(world: InvariantWorld) {
  const entries = twin(world);
  return [...run(world).touched]
    .map((id) => entries.get(id))
    .filter((entry): entry is TwinEntry => Boolean(entry?.timeInterval.end));
}

/** The finished entries that somebody saved since the installation, in a step of this file or of the harness. */
function finishedSaved(world: InvariantWorld) {
  const { before, touched } = run(world);
  return [...twin(world).values()].filter(
    ({ id, timeInterval }) =>
      timeInterval.end &&
      (touched.has(id) || (world.everyday(id) && !before.has(id))),
  );
}

export const invariants = defineInvariants({
  setup(world) {
    run(world).before = new Set(twin(world).keys());
  },
  defaults: {
    "a person splits an entry": {
      leaveOut:
        "The emulator sends no event for the second half, and this add-on knows an entry only by its events",
    },
  },
  invariants: [
    {
      name: "only entries shorter than the minimum are listed",
      description:
        "Every listed entry still exists in Clockify, is finished, has the listed duration and is shorter than the current minimum.",
      async check(world) {
        const entries = twin(world);
        const limit = run(world).minimum * 60;
        const rows = await listed(world);
        world.compared(rows.length, "an entry on the list");
        for (const row of rows) {
          const entry = entries.get(row.id);
          if (!entry)
            return `Entry ${row.id} is listed but was deleted in Clockify.`;
          if (!entry.timeInterval.end)
            return `Entry ${row.id} is listed while its timer runs.`;
          if (secondsOf(entry) !== row.seconds)
            return `Entry ${row.id} is listed with ${row.seconds} s, but Clockify has ${secondsOf(entry)} s.`;
          if (row.seconds >= limit)
            return `Entry ${row.id} (${row.seconds} s) is not shorter than the minimum of ${limit} s.`;
        }
      },
    },
    {
      name: "every short entry a user saved is listed",
      description:
        "A finished entry saved during the run and shorter than the minimum appears on the page, once.",
      async check(world) {
        const limit = run(world).minimum * 60;
        const ids = new Set((await listed(world)).map(({ id }) => id));
        const short = finishedSaved(world).filter(
          (entry) => secondsOf(entry) < limit,
        );
        world.compared(
          short.length,
          "a saved entry that is shorter than the minimum",
        );
        const missing = short.filter((entry) => !ids.has(entry.id));
        if (missing.length)
          return `${missing.length} short entries are missing from the list, such as ${missing[0]!.id}.`;
      },
    },
  ],
  steps: [
    {
      name: "a user saves a finished entry",
      weight: 4,
      async run(world) {
        const userId = world.random.pick(world.people())!;
        const start = Date.UTC(
          2026,
          0,
          1 + world.random.int(28),
          8 + world.random.int(8),
        );
        const length = minutes(world);
        const response = await send(world, userId, "POST", "/time-entries", {
          start: new Date(start).toISOString(),
          end: new Date(start + length * MINUTE).toISOString(),
          description: "Invariant step",
        });
        const created = (await response.json()) as TwinEntry;
        run(world).touched.add(created.id);
        world.note(`${userId} saved ${created.id} (${length} min)`);
      },
    },
    {
      name: "a user changes the length of an entry",
      weight: 2,
      async run(world) {
        const entry = world.random.pick(finishedTouched(world));
        if (!entry) return;
        const length = minutes(world);
        await send(world, entry.userId, "PUT", `/time-entries/${entry.id}`, {
          start: entry.timeInterval.start,
          end: new Date(
            Date.parse(entry.timeInterval.start) + length * MINUTE,
          ).toISOString(),
        });
        world.note(`${entry.id} now ${length} min`);
      },
    },
    {
      name: "a user deletes an entry",
      async run(world) {
        const entry = world.random.pick(finishedTouched(world));
        if (!entry) return;
        await send(world, entry.userId, "DELETE", `/time-entries/${entry.id}`);
        run(world).touched.delete(entry.id);
        world.note(`deleted ${entry.id}`);
      },
    },
    {
      name: "a user starts a timer and stops it",
      async run(world) {
        const userId = world.random.pick(world.people())!;
        const length = minutes(world);
        const end = Math.floor(world.now() / MINUTE) * MINUTE;
        const response = await send(world, userId, "POST", "/time-entries", {
          start: new Date(end - length * MINUTE).toISOString(),
          description: "Invariant step",
        });
        const started = (await response.json()) as TwinEntry;
        await send(world, userId, "PATCH", `/user/${userId}/time-entries`, {
          end: new Date(end).toISOString(),
        });
        run(world).touched.add(started.id);
        world.note(`${userId} stopped ${started.id} after ${length} min`);
      },
    },
    {
      name: "a user deletes an entry and restores it",
      async run(world) {
        const entry = world.random.pick(finishedTouched(world));
        if (!entry) return;
        await send(world, entry.userId, "DELETE", `/time-entries/${entry.id}`);
        await act(world, "timeEntries.restore", entry.id);
        world.note(`deleted and restored ${entry.id}`);
      },
    },
    {
      name: "a user splits an entry in half",
      async run(world) {
        const entry = world.random.pick(finishedTouched(world));
        // The page counts whole seconds, so each half gets whole seconds.
        if (!entry || !secondsOf(entry) || secondsOf(entry) % 2) return;
        await act(world, "timeEntries.split", entry.id);
        world.note(`split ${entry.id}`);
      },
    },
    {
      name: "a delivery arrives twice",
      async run(world) {
        world.repeatWebhooks();
        world.note("the next delivery repeats");
      },
    },
    {
      name: "an admin changes the minimum",
      async run(world) {
        const value = world.random.pick([1, 5, 10, 60])!;
        const response = await world.clock.sendLifecycle("SETTINGS_UPDATED", {
          settings: [
            {
              id: "minimumMinutes",
              name: "Shortest real entry, in minutes",
              value,
            },
          ],
        });
        if (!response.ok)
          throw new Error(`SETTINGS_UPDATED returned ${response.status}.`);
        run(world).minimum = value;
        world.note(`minimum ${value} min`);
      },
    },
  ],
  faults: [{ kind: "webhook-repeat" }],
});
