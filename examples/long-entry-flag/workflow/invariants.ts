import {
  defineInvariants,
  type InvariantWorld,
} from "@apet97/clockify-addon-sdk/testing";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";

const SECOND = 1000;
const HOUR = 3600 * SECOND;
const DAY = 24 * HOUR;
const TAG = "long-entry";
const DEFAULT_THRESHOLD = 10;

interface TwinEntry {
  readonly id: string;
  readonly userId: string;
  readonly workspaceId: string;
  readonly description?: string | null;
  readonly tagIds?: readonly string[] | null;
  readonly timeInterval: {
    readonly start: string;
    readonly end?: string | null;
  };
}

interface Saved {
  /** Whether the entry was longer than the threshold in force when a user last saved it. */
  readonly long: boolean;
  readonly description: string;
  readonly start: string;
  readonly end: string;
}

/** What the steps did in one run: the threshold the admin set, what users last saved and the day the run began. */
const runs = new WeakMap<
  object,
  {
    threshold: number;
    saved: Map<string, Saved>;
    before: Set<string>;
    slots: number;
    day: number;
  }
>();
function run(world: InvariantWorld) {
  let state = runs.get(world.clock);
  if (!state)
    runs.set(
      world.clock,
      (state = {
        threshold: DEFAULT_THRESHOLD,
        saved: new Map(),
        before: new Set(),
        slots: 0,
        day: Math.floor(world.now() / DAY) * DAY,
      }),
    );
  return state;
}

/** The threshold in whole seconds: 8.2 * 3600 is 29519.999999999996. With a threshold of 0 no entry is long. */
const limit = (world: InvariantWorld) =>
  Math.round(run(world).threshold * 3600) || Infinity;

/** Monday 00:00 UTC of the week that holds an instant, computed here rather than by the add-on. */
function weekOf(instant: number) {
  const day = Math.floor(instant / DAY);
  // 1970-01-01 was a Thursday: day 0 is three days after a Monday.
  return (day - ((day + 3) % 7)) * DAY;
}

/** An instant as the page shows it: the UTC date and minute. */
const minute = (instant: string) =>
  new Date(Date.parse(instant)).toISOString().slice(0, 16).replace("T", " ");

const secondsOf = ({ timeInterval: { start, end } }: TwinEntry) =>
  Math.round((Date.parse(end!) - Date.parse(start)) / 1000);

function twinEntries(world: InvariantWorld): Map<string, TwinEntry> {
  return new Map(
    (world.clock.state.entries as TwinEntry[])
      .filter((entry) => entry.workspaceId === world.workspaceId)
      .map((entry) => [entry.id, entry]),
  );
}

function flagTags(world: InvariantWorld) {
  return (
    world.clock.state.tags as {
      id: string;
      name: string;
      workspaceId?: string;
    }[]
  ).filter(
    (tag) =>
      tag.name === TAG &&
      (tag.workspaceId === undefined || tag.workspaceId === world.workspaceId),
  );
}

const flagged = (world: InvariantWorld, entry: TwinEntry) => {
  const ids = new Set(flagTags(world).map((tag) => tag.id));
  return (entry.tagIds ?? []).some((id) => ids.has(id));
};

/** The rows the page lists from, for every week. */
async function listed(world: InvariantWorld) {
  const rows = await world.db.run(
    sql(
      "SELECT entry_id, user_id, start_at, seconds FROM flagged_entries WHERE workspace_id = ?",
      [world.workspaceId],
    ),
  );
  return rows.map((row) => ({
    id: String(row.entry_id),
    userId: String(row.user_id),
    start: String(row.start_at),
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

/**
 * A length in seconds, most often at the threshold in force. An entry of exactly the threshold is not long, and one that
 * is a second longer is, so a threshold or a length that is rounded shows.
 */
function seconds(world: InvariantWorld) {
  const at = limit(world);
  const lengths = [3600, 26 * 3600];
  if (at < Infinity) lengths.push(at, at + 1);
  return world.random.pick(lengths)!;
}

/** Save a finished entry as a user would, and remember whether it is long under the current threshold. */
function remember(
  world: InvariantWorld,
  id: string,
  start: number,
  length: number,
  description: string,
) {
  run(world).saved.set(id, {
    long: length > limit(world),
    description,
    start: new Date(start).toISOString(),
    end: new Date(start + length * SECOND).toISOString(),
  });
}

/**
 * Remember what people saved in the steps of the harness. The rules are checked after each step, and only a step of this
 * file changes the threshold, so the threshold now is the one that was in force at the save.
 */
function rememberEveryday(world: InvariantWorld) {
  const { saved, before } = run(world);
  for (const [id, { description, timeInterval }] of twinEntries(world)) {
    const { start, end } = timeInterval;
    if (!end || before.has(id) || !world.everyday(id)) continue;
    const known = saved.get(id);
    if (
      known?.description === (description ?? "") &&
      same(known.start, start) &&
      same(known.end, end)
    )
      continue;
    const length = (Date.parse(end) - Date.parse(start)) / SECOND;
    remember(world, id, Date.parse(start), length, description ?? "");
  }
}

const same = (a: string, b: string) => Date.parse(a) === Date.parse(b);

/** The entries that the steps of this file saved. */
const ownSaved = (world: InvariantWorld) =>
  [...run(world).saved.keys()].filter((id) => !world.everyday(id));

export const invariants = defineInvariants({
  setup(world) {
    run(world).before = new Set(twinEntries(world).keys());
  },
  invariants: [
    {
      name: "an entry carries the long-entry tag exactly when it was longer than the threshold",
      description:
        "Each entry a user saved carries the long-entry tag if and only if it was longer than the threshold in force when the user last saved it. With a threshold of 0, which Clockify sends for an empty field, no entry gets the tag.",
      check(world) {
        rememberEveryday(world);
        const entries = twinEntries(world);
        for (const [id, saved] of run(world).saved) {
          const entry = entries.get(id);
          if (!entry) continue;
          world.compared(
            Number(saved.long),
            "an entry longer than the threshold",
          );
          if (flagged(world, entry) !== saved.long)
            return `Entry ${id} (${secondsOf(entry) / 3600} h) ${saved.long ? "lacks" : "carries"} the ${TAG} tag.`;
        }
      },
    },
    {
      name: "flagging changes nothing else on the entry",
      description:
        "The description, start and end of each entry are what the user last saved.",
      check(world) {
        const entries = twinEntries(world);
        for (const [id, saved] of run(world).saved) {
          const entry = entries.get(id);
          if (!entry) continue;
          world.compared(
            Number(flagged(world, entry)),
            "an entry that the add-on flagged",
          );
          if ((entry.description ?? "") !== saved.description)
            return `Entry ${id} has description ${JSON.stringify(entry.description)}, not ${JSON.stringify(saved.description)}.`;
          if (
            !same(entry.timeInterval.start, saved.start) ||
            !same(entry.timeInterval.end ?? "", saved.end)
          )
            return `Entry ${id} moved to ${entry.timeInterval.start} - ${entry.timeInterval.end}.`;
        }
      },
    },
    {
      name: "the workspace has at most one long-entry tag",
      description:
        "Repeated or concurrent deliveries never create a second tag named long-entry.",
      check(world) {
        const count = flagTags(world).length;
        world.compared(count, "a tag named long-entry");
        if (count > 1) return `${count} tags are named ${TAG}.`;
      },
    },
    {
      name: "the admin page lists exactly the flagged entries",
      description:
        "The add-on's list holds every existing entry that carries the long-entry tag, with its user, start and length, and nothing else.",
      async check(world) {
        const entries = twinEntries(world);
        const rows = await listed(world);
        const ids = new Set(rows.map((row) => row.id));
        world.compared(rows.length, "a flagged entry");
        for (const row of rows) {
          const entry = entries.get(row.id);
          if (!entry) return `Entry ${row.id} is listed but was deleted.`;
          if (!flagged(world, entry))
            return `Entry ${row.id} is listed without the ${TAG} tag.`;
          if (
            row.userId !== entry.userId ||
            !same(row.start, entry.timeInterval.start) ||
            row.seconds !== secondsOf(entry)
          )
            return `Entry ${row.id} is listed as ${JSON.stringify(row)}, but Clockify has ${entry.userId}, ${entry.timeInterval.start}, ${secondsOf(entry)} s.`;
        }
        for (const id of run(world).saved.keys()) {
          const entry = entries.get(id);
          if (entry && flagged(world, entry) && !ids.has(id))
            return `Flagged entry ${id} is not listed.`;
        }
      },
    },
    {
      name: "the admin page shows the flagged entries of the current week",
      description:
        "The page names the week (Monday to Sunday, UTC) that holds the current time, and lists exactly the flagged entries that start in that week, each with the name of its person.",
      async check(world) {
        const week = weekOf(world.now());
        const response = await world.clock.sendComponent("/components/flagged");
        // The week changed while the page was made: the next check compares it.
        if (weekOf(world.now()) !== week) return;
        if (!response.ok) return `The page answered ${response.status}.`;
        const texts = (await response.text())
          .split(/<[^>]+>/)
          .map((text) => text.replace(/\s+/g, " ").trim());
        const monday = new Date(week).toISOString().slice(0, 10);
        const named = /start in the week of (\S+) \(UTC\)/.exec(
          texts.join(" "),
        )?.[1];
        if (named !== monday)
          return `The page names the week of ${named}, but the current time is in the week of ${monday}.`;
        const shown = texts
          .flatMap((text) => {
            const [, person, start] =
              /^(.+) · (\d{4}-\d\d-\d\d \d\d:\d\d) UTC · /.exec(text) ?? [];
            return person ? [`${person} at ${start}`] : [];
          })
          .sort();
        const people = new Map(
          (world.clock.state.users as { id: string; name: string }[]).map(
            ({ id, name }) => [id, name],
          ),
        );
        const expected = [...twinEntries(world).values()]
          .filter((entry) => {
            const start = Date.parse(entry.timeInterval.start);
            return (
              flagged(world, entry) && start >= week && start < week + 7 * DAY
            );
          })
          .map(
            (entry) =>
              `${people.get(entry.userId)} at ${minute(entry.timeInterval.start)}`,
          )
          .sort();
        world.compared(
          expected.length,
          "a flagged entry that starts in the current week",
        );
        if (shown.join("; ") !== expected.join("; "))
          return `The page of the week of ${monday} shows [${shown.join("; ")}], but the flagged entries that start in it are [${expected.join("; ")}].`;
      },
    },
  ],
  steps: [
    {
      name: "a user saves a finished entry",
      weight: 4,
      async run(world) {
        const userId = world.random.pick(world.people())!;
        // Each new entry gets its own two-day slot, so no two entries overlap, whatever their lengths. The slots
        // lie around the day the run began (0, -2, +2, -4, +4 days and so on), so some entries start in the
        // current week and some in the weeks beside it.
        const slot = run(world).slots++;
        const days = (slot % 2 ? -1 : 1) * Math.ceil(slot / 2) * 2;
        const start = run(world).day + days * DAY + world.random.int(12) * HOUR;
        const length = seconds(world);
        // The twin answers a create only with a description, as its recordings have one.
        const description = world.random.pick([
          "Night shift",
          "Travel",
          "Support",
        ])!;
        const response = await send(world, userId, "POST", "/time-entries", {
          start: new Date(start).toISOString(),
          end: new Date(start + length * SECOND).toISOString(),
          description,
        });
        const created = (await response.json()) as TwinEntry;
        remember(world, created.id, start, length, description);
        world.note(`${userId} saved ${created.id} (${length} s)`);
      },
    },
    {
      name: "a user changes the length of an entry",
      weight: 2,
      async run(world) {
        const id = world.random.pick(ownSaved(world));
        const entry = id && twinEntries(world).get(id);
        if (!entry) return;
        const saved = run(world).saved.get(entry.id)!;
        const start = Date.parse(entry.timeInterval.start);
        const length = seconds(world);
        // A user's PUT without tagIds clears the entry's tags, as Clockify does.
        await send(world, entry.userId, "PUT", `/time-entries/${entry.id}`, {
          start: entry.timeInterval.start,
          end: new Date(start + length * SECOND).toISOString(),
          description: saved.description,
        });
        remember(world, entry.id, start, length, saved.description);
        world.note(`${entry.id} now ${length} s`);
      },
    },
    {
      name: "a user deletes an entry",
      async run(world) {
        const id = world.random.pick(ownSaved(world));
        const entry = id && twinEntries(world).get(id);
        if (!entry) return;
        await send(world, entry.userId, "DELETE", `/time-entries/${entry.id}`);
        run(world).saved.delete(entry.id);
        world.note(`deleted ${entry.id}`);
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
      name: "an admin changes the threshold",
      async run(world) {
        // The setting takes fractions, and 0 flags nothing.
        const value = world.random.pick([0, 7.5, 8.2, 12])!;
        const response = await world.clock.sendLifecycle("SETTINGS_UPDATED", {
          settings: [
            {
              id: "thresholdHours",
              name: "Flag entries longer than this many hours",
              value,
            },
          ],
        });
        if (!response.ok)
          throw new Error(`SETTINGS_UPDATED returned ${response.status}.`);
        run(world).threshold = value;
        world.note(`threshold ${value} h`);
      },
    },
  ],
  faults: [{ kind: "webhook-repeat" }],
});
