import {
  defineInvariants,
  type InvariantWorld,
} from "@apet97/clockify-addon-sdk/testing";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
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

/** The minimum in whole seconds: 8.3 * 60 is 498.00000000000006. */
const limit = (world: InvariantWorld) => Math.round(run(world).minimum * 60);

function twin(world: InvariantWorld): Map<string, TwinEntry> {
  return new Map(
    (world.clock.state.entries as TwinEntry[])
      .filter((entry) => entry.workspaceId === world.workspaceId)
      .map((entry) => [entry.id, entry]),
  );
}

/** The entries that the add-on keeps and that are shorter than the minimum the admin last set. */
async function listed(world: InvariantWorld) {
  const rows = await world.db.run(
    sql(
      "SELECT entry_id, seconds FROM entry_lengths WHERE workspace_id = ? AND seconds < ?",
      [world.workspaceId, limit(world)],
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

/** A change that people make in Clockify's own pages, where the public API has no request for it. Returns the record. */
async function act(
  world: InvariantWorld,
  change: "timeEntries.restore" | "timeEntries.split",
  timeEntryId: string,
) {
  const clock = world.clock as unknown as {
    act(
      change: string,
      input: { timeEntryId: string },
    ): Promise<{ record: unknown }>;
  };
  return (await clock.act(change, { timeEntryId })).record;
}

/** A user gives an entry another length. */
async function resize(world: InvariantWorld, entry: TwinEntry) {
  const { start } = entry.timeInterval;
  const length = seconds(world);
  await send(world, entry.userId, "PUT", `/time-entries/${entry.id}`, {
    start,
    end: new Date(Date.parse(start) + length * SECOND).toISOString(),
  });
  world.note(`${entry.id} now ${length} s`);
}

/**
 * A length, most often at the minimum in force. An entry of exactly the minimum is not short, and one that is a second
 * shorter is, so a minimum that is rounded shows. Every entry has a length, also with a minimum of 0.
 */
function seconds(world: InvariantWorld) {
  const at = Math.max(limit(world), 2);
  return world.random.pick([at - 1, at, 5400])!;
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
  invariants: [
    {
      name: "only entries shorter than the minimum are listed",
      description:
        "Every listed entry still exists in Clockify, is finished, has the listed duration and is shorter than the current minimum.",
      async check(world) {
        const entries = twin(world);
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
          if (row.seconds >= limit(world))
            return `Entry ${row.id} (${row.seconds} s) is not shorter than the minimum of ${limit(world)} s.`;
        }
      },
    },
    {
      name: "every short entry a user saved is listed",
      description:
        "A finished entry saved during the run and shorter than the minimum appears on the page, once.",
      async check(world) {
        const ids = new Set((await listed(world)).map(({ id }) => id));
        const short = finishedSaved(world).filter(
          (entry) => secondsOf(entry) < limit(world),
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
    {
      name: "the admin page shows the short entries",
      description:
        "The page names the minimum that the admin last set. It lists exactly the finished entries that users saved during the run and that are shorter, each with its person and its length, the shortest first.",
      async check(world) {
        const response = await world.clock.sendComponent("/components/review");
        if (!response.ok) return `The page answered ${response.status}.`;
        const texts = (await response.text())
          .split(/<[^>]+>/)
          .map((text) => text.replace(/\s+/g, " ").trim());
        const { minimum } = run(world);
        const named = /entries shorter than (\S+) minutes/.exec(
          texts.join(" "),
        )?.[1];
        if (Number(named) !== minimum)
          return `The page names a minimum of ${named} min, not ${minimum} min.`;
        const shown = texts.filter((text) => / · \d+ min \d+ s$/.test(text));
        const people = world.clock.state.users as {
          id: string;
          name: string;
        }[];
        const expected = finishedSaved(world)
          .map((entry) => ({ ...entry, length: secondsOf(entry) }))
          .filter(({ length }) => length < limit(world))
          .sort((a, b) => a.length - b.length)
          .map(({ userId, length }) => {
            const person = people.find(({ id }) => id === userId)?.name;
            return `${person} · ${Math.floor(length / 60)} min ${length % 60} s`;
          });
        world.compared(expected.length, "a short entry on the page");
        // Entries of the same length have no order among them.
        const lengths = (rows: string[]) =>
          rows.map((row) => row.split("·")[1]);
        if (
          [...shown].sort().join() !== [...expected].sort().join() ||
          lengths(shown).join() !== lengths(expected).join()
        )
          return `With a minimum of ${minimum} min the page shows [${shown.join("; ")}], but the short entries are [${expected.join("; ")}].`;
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
        const length = seconds(world);
        const response = await send(world, userId, "POST", "/time-entries", {
          start: new Date(start).toISOString(),
          end: new Date(start + length * SECOND).toISOString(),
          description: "Invariant step",
        });
        const created = (await response.json()) as TwinEntry;
        run(world).touched.add(created.id);
        world.note(`${userId} saved ${created.id} (${length} s)`);
      },
    },
    {
      name: "a user changes the length of an entry",
      weight: 2,
      async run(world) {
        const entry = world.random.pick(finishedTouched(world));
        if (entry) await resize(world, entry);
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
        const length = seconds(world);
        const end = Math.floor(world.now() / MINUTE) * MINUTE;
        const response = await send(world, userId, "POST", "/time-entries", {
          start: new Date(end - length * SECOND).toISOString(),
          description: "Invariant step",
        });
        const started = (await response.json()) as TwinEntry;
        await send(world, userId, "PATCH", `/user/${userId}/time-entries`, {
          end: new Date(end).toISOString(),
        });
        run(world).touched.add(started.id);
        world.note(`${userId} stopped ${started.id} after ${length} s`);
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
      name: "a user splits an entry in half and changes the new half",
      async run(world) {
        const entry = world.random.pick(finishedTouched(world));
        // The page counts whole seconds, so each half gets whole seconds.
        if (!entry || !secondsOf(entry) || secondsOf(entry) % 2) return;
        const parts = await act(world, "timeEntries.split", entry.id);
        world.note(`split ${entry.id}`);
        const half = (parts as TwinEntry[])[1]!;
        await resize(world, half);
        run(world).touched.add(half.id);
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
        // The setting takes fractions. Clockify stores an emptied field as 0.
        const value = world.random.pick([0, 2.5, 8.3, 60])!;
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
