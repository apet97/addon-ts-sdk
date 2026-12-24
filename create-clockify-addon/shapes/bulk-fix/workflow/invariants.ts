import {
  defineInvariants,
  type InvariantEntry,
  type InvariantUser,
  type InvariantWorld,
} from "@apet97/clockify-addon-sdk/testing";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MEMBER = "0000000000000000000000b2";
// The twin has recordings of an owner's update of their own entry on a public project, of an entry with a tag and
// no project, and of another person's entry without a project.
const PROJECT = "000000000000000000000a03";
const TEXT = "Client work";

/** What a run did: the entries that the admin chose, and what each entry was before or a person made of it. */
interface Done {
  readonly chosen: Set<string>;
  readonly before: Map<string, string>;
  /** The value of each entry's tick box on the page that the admin opened. Later an entry can change or go. */
  readonly offered: Map<string, string>;
  /** The outcome that the page must show for each entry of the last fix. */
  outcomes: Record<string, string>;
  /** An entry that Clockify does not give to the add-on. */
  unreadable?: string;
  /** An entry that its owner deleted, or deletes when the add-on is about to save it. */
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
        offered: new Map(),
        outcomes: {},
      }),
    );
  return state;
}

const entries = (world: InvariantWorld) => world.clock.state.entries;
/** The entries that the steps of this file may change. */
const own = (world: InvariantWorld) =>
  entries(world).filter(({ id }) => !world.everyday(id));

/** The finished working time. The page lists no running timer and no break. */
const work = (world: InvariantWorld) =>
  entries(world).filter(
    ({ type, timeInterval }) =>
      timeInterval.end && (type ?? "REGULAR") === "REGULAR",
  );

/** The label of a person. Two people with one name have their email address beside it. */
function personName(users: readonly InvariantUser[], id: string) {
  const user = users.find((item) => item.id === id);
  if (!user) return id;
  const namesakes = users.filter(({ name }) => name === user.name);
  return namesakes.length > 1 ? `${user.name} (${user.email})` : user.name;
}

/** The entries that the admin can choose, in the order of the page that they opened. The harness changes its own. */
const choices = (world: InvariantWorld) =>
  [...done(world).offered.keys()]
    .filter((id) => !world.everyday(id))
    .flatMap((id) => work(world).filter((entry) => entry.id === id));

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
const keep = (entry: InvariantEntry) => {
  const { id, userId, description, timeInterval, projectId, tagIds, billable } =
    entry;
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

/** How the page names an entry: the start in the time zone of the admin, the hours and the person. */
function named(world: InvariantWorld, kept: string) {
  const { userId, start, end } = JSON.parse(kept) as {
    userId: string;
    start: number;
    end: number;
  };
  const { users } = world.clock.state;
  const time = new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: world.setting.timeZone,
  });
  return `${time.format(start)}, ${((end - start) / HOUR).toFixed(2)} h, ${personName(users, userId)}`;
}

async function ownerDeletes(world: InvariantWorld, { id }: InvariantEntry) {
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
  entry: InvariantEntry,
  text: string,
) {
  const { projectId, tagIds, billable, timeInterval } = entry;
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

/**
 * The admin chooses entries, and the add-on starts to fix them. The request names the first entry twice, with its start
 * in other words, as only a changed request does. The add-on takes it once.
 */
async function startFix(
  world: InvariantWorld,
  picked: readonly InvariantEntry[],
) {
  const state = done(world);
  const values = picked.map(({ id }) => state.offered.get(id)!);
  const response = await world.action("/actions/apply", {
    entries: [...values, values[0]!.replace("Z", "+00:00")],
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

/** The table of the last fix: its caption, and each entry with its outcome. */
async function lastFix(world: InvariantWorld) {
  const page = await (
    await world.clock.sendComponent("/components/fix")
  ).text();
  const table = /<caption[^>]*>The last fix(.*?)<\/table>/s.exec(page)?.[1];
  return {
    caption: table?.split("</caption>")[0] ?? "",
    rows: [
      ...(table ?? "").matchAll(
        /<th[^>]*>([^<]*)<\/th>\s*<td[^>]*>(.*?)<\/td>/gs,
      ),
    ].map(([, entry, outcome]) => `${entry}: ${outcome}`),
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
            end: new Date(start + ((index + 1) * HOUR) / 2).toISOString(),
          },
        };
      }),
    },
  }),
  // Entries on both edges of the days that the page opens with, and a timer that runs. Then the admin opens the page for
  // all days, and the steps choose from it.
  async setup(world) {
    const { from, to, timeZone } = opened(world);
    const first = startOf(from, timeZone);
    const over = startOf(dayAfter(to), timeZone);
    for (const start of [first - HOUR, first, over - HOUR, over])
      await memberSaves(world, start, 1);
    await memberSaves(world, world.now() - HOUR);
    const page = await world.clock.sendComponent(
      `/components/fix?from=${dayOf(first - 30 * DAY, timeZone)}&to=${dayAfter(to)}`,
    );
    for (const [, value, id] of (await page.text()).matchAll(
      /<input[^>]*name="entries"[^>]* value="((\w+)[^"]*)"/g,
    ))
      done(world).offered.set(id!, value!);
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
    const last =
      request.method === "PUT" &&
      id === state?.deleted &&
      entries(world).find((entry) => entry.id === id);
    if (last) await ownerDeletes(world, last);
    const answer = await next(request);
    if (request.method !== "PUT" || !answer.ok || !state?.dies) return answer;
    state.dies();
    return new Promise<never>(() => undefined);
  },
  invariants: [
    {
      name: "the page lists exactly the entries that break the rule",
      description:
        "It opens with the finished working time of the last 30 days and today, in the time zone of the admin, and names the person, the start and the hours of each entry. None of them is chosen.",
      async check(world) {
        const page = await (
          await world.clock.sendComponent("/components/fix")
        ).text();
        const boxes = [
          ...page.matchAll(
            /<input[^>]*name="entries"[^>]* value="(\w+)[^"]*"[^>]*><label[^>]*>(.*?)<\/label>/g,
          ),
        ];
        if (boxes.some(([box]) => /\schecked\b/.test(box)))
          return "An entry is chosen before the admin chooses it.";
        const { from, to, timeZone } = opened(world);
        const shown = boxes.map(([, id, label]) => `${id}: ${label}`).sort();
        const wanted = work(world)
          .filter(({ description, timeInterval }) => {
            const day = dayOf(Date.parse(timeInterval.start), timeZone);
            return !description && day >= from && day <= to;
          })
          .map((entry) => `${entry.id}: ${named(world, keep(entry))}`)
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
          const old = JSON.parse(before.get(entry.id)!) as InvariantEntry;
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
        "An entry is fixed, already right, deleted or not sent, as Clockify has it. The entries stand in the order in which the admin chose them. One entry that Clockify does not give does not stop the others. A fix that stopped says so, and goes on within an hour.",
      async check(world) {
        const { outcomes, before } = done(world);
        world.compared(Object.keys(outcomes).length, "an entry of a fix");
        const shown = (await lastFix(world)).rows.join("; ");
        const wanted = Object.entries(outcomes)
          .map(
            ([id, outcome]) => `${named(world, before.get(id)!)}: ${outcome}`,
          )
          .join("; ");
        if (shown !== wanted)
          return `The page shows [${shown}], not [${wanted}].`;
      },
    },
  ],
  steps: [
    {
      name: "an admin fixes the entries that they chose",
      weight: 2,
      async run(world) {
        // Also entries that a person described or deleted since the admin opened the page.
        const picked = choices(world).filter(() => world.random.chance(0.4));
        const [first, second] = picked;
        if (!first) return;
        const state = done(world);
        if (world.random.chance(0.3)) {
          state.deleted = first.id;
          // An entry without a text goes later: after the add-on read it, and before it saves it.
          if (first.description) await ownerDeletes(world, first);
        } else if (second && world.random.chance(0.4))
          state.unreadable = first.id;
        await world.finished(await startFix(world, picked));
        state.unreadable = undefined;
      },
    },
    {
      name: "the process dies while a fix runs",
      async run(world) {
        const open = choices(world).filter(({ description }) => !description);
        if (open.length < 2) return;
        const state = done(world);
        const dead = new Promise<void>((resolve) => (state.dies = resolve));
        const run = await startFix(world, open);
        await dead;
        state.dies = undefined;
        const second = await world.action("/actions/apply", {
          entries: [state.offered.get(open[0]!.id)!],
          text: TEXT,
        });
        const { status, message } = (await second.json()) as {
          status?: string;
          message?: string;
        };
        if (status !== "refused" || !message?.startsWith("Another fix runs."))
          throw new Error(`A second fix got ${status}: ${message}`);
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
        const entry = world.random.pick(
          work(world).filter(({ id }) => !world.everyday(id)),
        )!;
        done(world).chosen.delete(entry.id);
        await ownerSaves(world, entry, world.random.pick(["", "My text"])!);
      },
    },
    {
      name: "a member tries to start a fix",
      async run(world) {
        const { status } = await world.action(
          "/actions/apply",
          { entries: [...done(world).offered.values()], text: "No" },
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
