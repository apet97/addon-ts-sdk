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

interface Person {
  readonly id: string;
  readonly name: string;
  readonly email: string;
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

/** The finished working time. The page lists no running timer and no break. */
const work = (world: InvariantWorld) =>
  entries(world).filter(
    ({ type, timeInterval }) =>
      timeInterval.end && (type ?? "REGULAR") === "REGULAR",
  );
/** The entries that an admin can choose in the steps of this file. */
const choice = (world: InvariantWorld) =>
  work(world).filter(({ id }) => !world.everyday(id));

/** The label of a person. Two people with one name have their email address beside it. */
function personName(users: readonly Person[], id: string) {
  const user = users.find((item) => item.id === id);
  if (!user) return id;
  const namesakes = users.filter(({ name }) => name === user.name);
  return namesakes.length > 1 ? `${user.name} (${user.email})` : user.name;
}

/** The calendar day of an instant in a time zone, worked out here and not by the add-on. */
const dayOf = (instant: number, timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone }).format(instant);

const dayAfter = (day: string) =>
  new Date(Date.parse(day) + DAY).toISOString().slice(0, 10);

/** The first instant of a day in a time zone, searched here in steps of 15 minutes. */
function startOf(day: string, timeZone: string) {
  let at = Date.parse(day) - 14 * HOUR;
  while (dayOf(at, timeZone) < day) at += HOUR / 4;
  return at;
}

/** The days that the page opens with: the last 30 days and today, in the time zone of the admin. */
function opened(world: InvariantWorld) {
  const { timeZone } = world.setting;
  return {
    from: dayOf(world.now() - 30 * DAY, timeZone),
    to: dayOf(world.now(), timeZone),
    timeZone,
  };
}

/** The member saves an entry without a description. Without hours, it is a running timer. */
async function memberSaves(
  world: InvariantWorld,
  start: number,
  hours?: number,
) {
  const response = await world.userFetch(MEMBER)(
    new Request(
      `${world.clock.url}/workspaces/${world.workspaceId}/time-entries`,
      {
        method: "POST",
        headers: { "x-api-key": "local", "content-type": "application/json" },
        body: JSON.stringify({
          start: iso(start),
          ...(hours && { end: iso(start + hours * HOUR) }),
        }),
      },
    ),
  );
  if (!response.ok)
    throw new Error(`Saving an entry returned ${response.status}.`);
}

/** Clockify keeps the start and the end of an entry in whole seconds. */
const iso = (at: number) =>
  new Date(Math.floor(at / 1000) * 1000).toISOString();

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
  // Entries of two people. One has a description, one is a break, and one is older than the days that the page opens with.
  emulator: (_seed, { now }) => ({
    seed: {
      entries: [2, 3, 5, 8, 13, 45, 4].map((days, index) => {
        const start = Math.floor(Date.parse(now) / HOUR) * HOUR - days * DAY;
        return {
          id: `5eed0000000000000000000${index}`,
          userId: index % 2 ? MEMBER : "000000000000000000000002",
          type: index === 6 ? "BREAK" : "REGULAR",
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
  // Entries on both edges of the days that the page opens with, and a timer that runs.
  async setup(world) {
    const { from, to, timeZone } = opened(world);
    const first = startOf(from, timeZone);
    const over = startOf(dayAfter(to), timeZone);
    for (const start of [first - HOUR, first, over - HOUR, over])
      await memberSaves(world, start, 1);
    await memberSaves(world, world.now() - HOUR);
  },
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
      description:
        "It opens with the finished working time of the last 30 days and today, in the time zone of the admin, and names the person and the start of each entry. None of them is chosen.",
      async check(world) {
        const page = await (
          await world.clock.sendComponent("/components/fix")
        ).text();
        const boxes = [
          ...page.matchAll(
            /<input[^>]*name="entries"[^>]* value="(\w+)"[^>]*><label[^>]*>(.*?)<\/label>/g,
          ),
        ];
        if (boxes.some(([box]) => /\schecked\b/.test(box)))
          return "An entry is chosen before the admin chooses it.";
        const { from, to, timeZone } = opened(world);
        const users = world.clock.state.users as unknown as Person[];
        const time = new Intl.DateTimeFormat("en-GB", {
          dateStyle: "medium",
          timeStyle: "short",
          timeZone,
        });
        const shown = boxes.map(([, id, label]) => `${id}: ${label}`).sort();
        const wanted = work(world)
          .filter(({ description, timeInterval }) => {
            const day = dayOf(Date.parse(timeInterval.start), timeZone);
            return !description && day >= from && day <= to;
          })
          .map(
            ({ id, userId, timeInterval }) =>
              `${id}: ${personName(users, userId)}, ${time.format(Date.parse(timeInterval.start))}`,
          )
          .sort();
        world.compared(wanted.length, "an entry without a description");
        if (shown.join("; ") !== wanted.join("; "))
          return `The page lists [${shown.join("; ")}]. Without a description are [${wanted.join("; ")}].`;
        if (page.includes("The list shows the first"))
          return "The page says that it leaves entries out, and it lists each one.";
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
        const picked = choice(world).filter(() => world.random.chance(0.4));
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
        const open = choice(world).filter(({ description }) => !description);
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
        const entry = world.random.pick(choice(world))!;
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
