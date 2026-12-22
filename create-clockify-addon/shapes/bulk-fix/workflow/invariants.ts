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
  /** The outcome that the page must show for each entry of the last fix. */
  outcomes: Record<string, string>;
  /** An entry that Clockify does not give to the add-on. */
  unreadable?: string;
  /** An entry that its owner deleted. */
  deleted?: string;
  /** Called when Clockify has taken an update. The add-on gets no answer: its process dies. */
  dies?: () => void;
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
        outcomes: {},
      }),
    );
  return state;
}

const entries = (world: InvariantWorld) =>
  world.clock.state.entries as TwinEntry[];
/** The entries that the steps of this file may change. */
const own = (world: InvariantWorld) =>
  entries(world).filter(({ id }) => !world.everyday(id));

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

async function ownerDeletes(world: InvariantWorld, { id }: TwinEntry) {
  const response = await world.userFetch()(
    new Request(
      `${world.clock.url}/workspaces/${world.workspaceId}/time-entries/${id}`,
      { method: "DELETE", headers: { "x-api-key": "local" } },
    ),
  );
  if (!response.ok) throw new Error(`The delete returned ${response.status}.`);
}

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

/** The admin chooses entries, and the add-on starts to fix them. */
async function startFix(world: InvariantWorld, picked: readonly TwinEntry[]) {
  const state = done(world);
  const response = await world.action("/actions/apply", {
    entries: picked.map(({ id }) => id),
    text: TEXT,
  });
  const { run } = (await response.json()) as { run?: string };
  if (!run) throw new Error(`The fix answered ${response.status}.`);
  state.outcomes = Object.fromEntries(
    picked.map(({ id, description }) => {
      if (id === state.unreadable) return [id, "not sent"];
      if (id === state.deleted) return [id, "deleted"];
      state.chosen.add(id);
      return [id, description ? "already right" : "fixed"];
    }),
  );
  return run;
}

/** The table of the last fix: its caption and the outcome of each entry. */
async function lastFix(world: InvariantWorld) {
  const page = await (
    await world.clock.sendComponent("/components/fix")
  ).text();
  const table = /<caption[^>]*>The last fix(.*?)<\/table>/s.exec(page)?.[1];
  return {
    caption: table?.split("</caption>")[0] ?? "",
    outcomes: Object.fromEntries(
      [
        ...(table ?? "").matchAll(
          /<th[^>]*>(\w{24})<\/th>\s*<td[^>]*>(.*?)<\/td>/gs,
        ),
      ].map(([, id, outcome]) => [id!, outcome!]),
    ),
  };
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
  async transport(request, next, world) {
    const state = runs.get(world.clock);
    const id = new URL(request.url).pathname.split("/").at(-1);
    if (request.method === "GET" && id === state?.unreadable)
      // The client reads again a few times. The header keeps these pauses short.
      return Response.json(
        { message: "Down" },
        { status: 500, headers: { "retry-after": "0" } },
      );
    const answer = await next(request);
    if (request.method !== "PUT" || !answer.ok || !state?.dies) return answer;
    state.dies();
    return new Promise<never>(() => undefined);
  },
  invariants: [
    {
      name: "the page lists exactly the entries that break the rule",
      description: "None of them is chosen when the page opens.",
      async check(world) {
        const page = await (
          await world.clock.sendComponent("/components/fix")
        ).text();
        const boxes = [
          ...page.matchAll(
            /<input[^>]*name="entries"[^>]* value="(\w+)"[^>]*>/g,
          ),
        ];
        const shown = boxes.map(([, id]) => id);
        if (boxes.some(([box]) => /\schecked\b/.test(box)))
          return "An entry is chosen before the admin chooses it.";
        const wanted = entries(world)
          .filter(
            ({ description, timeInterval }) =>
              !description &&
              Date.parse(timeInterval.start) > world.now() - 30 * DAY,
          )
          .map(({ id }) => id);
        world.compared(wanted.length, "an entry without a description");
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
        world.compared(chosen.size, "an entry that the admin chose");
        for (const entry of own(world)) {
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
    {
      name: "the page gives the outcome of each entry of the last fix",
      description:
        "An entry is fixed, already right, deleted or not sent, as Clockify has it. One entry that Clockify does not give does not stop the others. A fix that stopped says so, and goes on within an hour.",
      async check(world) {
        const { outcomes } = done(world);
        world.compared(Object.keys(outcomes).length, "an entry of a fix");
        const shown = (await lastFix(world)).outcomes;
        const text = (map: Record<string, string>) =>
          Object.entries(map)
            .map((pair) => pair.join(" "))
            .sort()
            .join(", ");
        if (text(shown) !== text(outcomes))
          return `The page shows [${text(shown)}], not [${text(outcomes)}].`;
      },
    },
  ],
  steps: [
    {
      name: "an admin fixes the entries that they chose",
      weight: 2,
      async run(world) {
        // Also entries that a person described or deleted since the admin opened the page.
        const picked = own(world).filter(() => world.random.chance(0.4));
        const [first, second] = picked;
        if (!first) return;
        const state = done(world);
        if (world.random.chance(0.3)) {
          await ownerDeletes(world, first);
          state.deleted = first.id;
        } else if (second && world.random.chance(0.4))
          state.unreadable = first.id;
        await world.finished(await startFix(world, picked));
        state.unreadable = undefined;
      },
    },
    {
      name: "the process dies while a fix runs",
      async run(world) {
        const open = own(world).filter(({ description }) => !description);
        if (open.length < 2) return;
        const state = done(world);
        const dead = new Promise<void>((resolve) => (state.dies = resolve));
        const run = await startFix(world, open);
        await dead;
        state.dies = undefined;
        await world.restart({ crash: true, laterMs: HOUR });
        const { caption } = await lastFix(world);
        if (!caption.includes("stopped"))
          throw new Error(`The page says "The last fix${caption}".`);
        await world.runSchedules();
        await world.finished(run);
        // Clockify took the first update, so the second run finds nothing to do there.
        state.outcomes[open[0]!.id] = "already right";
      },
    },
    {
      name: "the owner changes an entry in Clockify",
      async run(world) {
        const entry = world.random.pick(own(world))!;
        done(world).chosen.delete(entry.id);
        await ownerSaves(world, entry, world.random.pick(["", "My text"])!);
      },
    },
    {
      name: "a member tries to start a fix",
      async run(world) {
        const { status } = await world.action(
          "/actions/apply",
          { entries: own(world).map(({ id }) => id), text: "No" },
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
