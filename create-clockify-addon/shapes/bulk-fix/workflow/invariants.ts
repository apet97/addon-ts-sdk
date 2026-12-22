import {
  defineInvariants,
  type InvariantWorld,
} from "@apet97/clockify-addon-sdk/testing";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MEMBER = "0000000000000000000000b2";
// The twin has recordings of an owner's update of their own entry on a public project, of an entry with a tag and
// no project, and of another person's entry without a project.
const PROJECT = "000000000000000000000a03";
const TEXT = "Client work";

interface TwinEntry {
  readonly id: string;
  readonly userId: string;
  readonly description?: string | null;
  readonly type?: string | null;
  readonly timeInterval: {
    readonly start: string;
    readonly end?: string | null;
  };
}

/** What a run did: the entries that the admin chose, and what each entry was before or a person made of it. */
interface Done {
  readonly chosen: Set<string>;
  readonly before: Map<string, string>;
}
const runs = new WeakMap<object, Done>();
function done(world: InvariantWorld): Done {
  let state = runs.get(world.clock);
  if (!state)
    runs.set(
      world.clock,
      (state = {
        chosen: new Set(),
        before: new Map(entries(world).map((entry) => [entry.id, keep(entry)])),
      }),
    );
  return state;
}

const entries = (world: InvariantWorld) =>
  world.clock.state.entries as TwinEntry[];

/** Every field of an entry as text. The fix may change only the description of a chosen entry without one. */
const keep = (entry: TwinEntry) => {
  const { id, userId, description, timeInterval, ...rest } = entry;
  const { projectId, tagIds, billable } = rest as Record<string, unknown>;
  return JSON.stringify({
    id,
    userId,
    description: description ?? "",
    start: Date.parse(timeInterval.start),
    end: Date.parse(timeInterval.end ?? ""),
    projectId: projectId ?? null,
    tagIds: tagIds ?? [],
    billable,
  });
};

async function ownerSaves(
  world: InvariantWorld,
  entry: TwinEntry,
  text: string,
) {
  const { projectId, tagIds, billable, timeInterval } = entry as TwinEntry &
    Record<string, unknown>;
  const response = await world.userFetch()(
    new Request(
      `${world.clock.url}/workspaces/${world.workspaceId}/time-entries/${entry.id}`,
      {
        method: "PUT",
        headers: { "x-api-key": "local", "content-type": "application/json" },
        body: JSON.stringify({
          start: timeInterval.start,
          end: timeInterval.end,
          ...(projectId !== null && { projectId }),
          tagIds,
          billable,
          description: text,
        }),
      },
    ),
  );
  if (!response.ok) throw new Error(`The edit returned ${response.status}.`);
  const now = entries(world).find(({ id }) => id === entry.id)!;
  done(world).before.set(entry.id, keep(now));
}

export const invariants = defineInvariants({
  runs: 6,
  length: 6,
  // Entries without a description of two people, some of them outside the 30 days that the page opens with.
  emulator: (_seed, { now }) => ({
    seed: {
      entries: [2, 3, 5, 8, 13, 45].map((days, index) => {
        const start = Math.floor(Date.parse(now) / HOUR) * HOUR - days * DAY;
        return {
          id: `5eed0000000000000000000${index}`,
          userId: index % 2 ? MEMBER : "000000000000000000000002",
          projectId: index && index % 2 === 0 ? PROJECT : null,
          billable: index % 2 === 0,
          description: index === 3 ? "Done" : "",
          tagIds: index ? [] : ["000000000000000000000c01"],
          timeInterval: {
            start: new Date(start).toISOString(),
            end: new Date(start + HOUR).toISOString(),
          },
        };
      }),
    },
  }),
  invariants: [
    {
      name: "the page lists exactly the entries that break the rule",
      async check(world) {
        const page = await world.clock.sendComponent("/components/fix");
        const shown = [
          ...(await page.text()).matchAll(/name="entries"[^>]* value="(\w+)"/g),
        ].map(([, id]) => id);
        const wanted = entries(world)
          .filter(
            ({ description, timeInterval }) =>
              !description &&
              Date.parse(timeInterval.start) > world.now() - 30 * DAY,
          )
          .map(({ id }) => id);
        if (shown.sort().join() !== wanted.sort().join())
          return `The page lists [${shown.join()}]. Without a description are [${wanted.join()}].`;
      },
    },
    {
      name: "each chosen entry has a text, and nothing else changes",
      description:
        "An entry that the admin chose gets the text when it still has none. Every other entry and every other field stays as a person left it.",
      check(world) {
        const { chosen, before } = done(world);
        for (const entry of entries(world)) {
          const old = JSON.parse(before.get(entry.id)!) as TwinEntry;
          const fixed = chosen.has(entry.id) && !old.description;
          const wanted = JSON.stringify({
            ...old,
            ...(fixed && { description: TEXT }),
          });
          if (keep(entry) !== wanted)
            return `Entry ${entry.id} is ${keep(entry)}, not ${wanted}.`;
        }
      },
    },
  ],
  steps: [
    {
      name: "an admin fixes the entries that they chose",
      weight: 2,
      async run(world) {
        // Also entries that a person described since the admin opened the page.
        const picked = entries(world).filter(() => world.random.chance(0.4));
        if (!picked.length) return;
        done(world);
        const response = await world.action("/actions/apply", {
          entries: picked.map(({ id }) => id),
          text: TEXT,
        });
        const { run } = (await response.json()) as { run?: string };
        if (!run) throw new Error(`The fix answered ${response.status}.`);
        await world.finished(run);
        for (const { id } of picked) done(world).chosen.add(id);
      },
    },
    {
      name: "the owner changes an entry in Clockify",
      async run(world) {
        const entry = world.random.pick(entries(world))!;
        done(world).chosen.delete(entry.id);
        await ownerSaves(world, entry, world.random.pick(["", "My text"])!);
      },
    },
    {
      name: "a member tries to start a fix",
      async run(world) {
        const { status } = await world.action(
          "/actions/apply",
          { entries: entries(world).map(({ id }) => id), text: "No" },
          { user: MEMBER },
        );
        if (status !== 403) throw new Error(`A member got ${status}.`);
      },
    },
  ],
  faults: [
    { kind: "clockify-429", operation: "timeEntries.update", retryAfter: 0 },
  ],
});
