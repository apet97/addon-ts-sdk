import {
  defineInvariants,
  type InvariantWorld,
} from "@apet97/clockify-addon-sdk/testing";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const PAGE = "/components/calendar";
/** The weeks of the events, counted from the week in which the run begins. A series has one occurrence in each of two. */
const WEEKS = [0, 1, 2];

interface TwinEntry {
  readonly id: string;
  readonly userId: string;
  readonly description?: string | null;
  readonly projectId?: string | null;
  readonly timeInterval: {
    readonly start: string;
    readonly end?: string | null;
  };
}

/** An event in the calendar of a person. `name` is in its title at all times and tells it from every other event. */
interface Event {
  readonly name: string;
  readonly kind: "single" | "night" | "series" | "allDay" | "private";
  title: string;
  /** The start in UTC, or midnight of an all-day event. */
  start: number;
  length: number;
  gone: boolean;
}
interface Person {
  readonly id: string;
  readonly address: string;
  readonly events: Event[];
}
interface Run {
  readonly people: Person[];
  readonly project: string;
  /** A Tuesday at 00:00 UTC in the first week of the run. */
  readonly base: number;
  /** The entries as a person left them in Clockify. Null for a deleted one. */
  readonly own: Map<string, string | null>;
  /** The occurrences about which the person decided: an edit, a deletion, or left out. */
  readonly decided: Set<string>;
  readonly leftOut: Set<string>;
  /** What an accept wrote although it had to write nothing. */
  readonly wrong: string[];
  stale: number;
  broken: number;
  count: number;
}
const runs = new WeakMap<object, Run>();
const run = (world: InvariantWorld) => runs.get(world.clock) as Run;

const entriesOf = (world: InvariantWorld, userId: string) =>
  (world.clock.state.entries as TwinEntry[]).filter(
    (entry) => entry.userId === userId,
  );
const contentOf = ({ description, projectId, timeInterval }: TwinEntry) =>
  JSON.stringify([
    description,
    projectId,
    Date.parse(timeInterval.start),
    Date.parse(timeInterval.end ?? ""),
  ]);
/** The entries of an event, whoever changed them. */
const named = (world: InvariantWorld, person: Person, { name }: Event) =>
  entriesOf(world, person.id).filter(({ description }) =>
    ` ${description} `.includes(` ${name} `),
  );
/** Each occurrence stays in its week, so the week tells the occurrences of a series apart. */
const occurrenceOf = (world: InvariantWorld, event: Event, start: number) =>
  event.kind === "series"
    ? `${event.name}/${Math.round((start - run(world).base) / WEEK - 0.2)}`
    : event.name;

const compact = (at: number) =>
  new Date(at).toISOString().slice(0, 19).replace(/[-:]/g, "");
function fileOf({ events }: Person) {
  const lines = events
    .filter(({ gone }) => !gone)
    .flatMap(({ name, kind, title, start, length }) => [
      "BEGIN:VEVENT",
      `UID:${name}@calendar`,
      `SUMMARY:${title}`,
      ...(kind === "allDay"
        ? [
            `DTSTART;VALUE=DATE:${compact(start).slice(0, 8)}`,
            `DTEND;VALUE=DATE:${compact(start + length).slice(0, 8)}`,
          ]
        : [`DTSTART:${compact(start)}Z`, `DTEND:${compact(start + length)}Z`]),
      ...(kind === "series" ? ["RRULE:FREQ=WEEKLY;COUNT=2"] : []),
      "END:VEVENT",
    ]);
  return ["BEGIN:VCALENDAR", ...lines, "END:VCALENDAR", ""].join("\r\n");
}

const unescaped = (text: string) =>
  text.replaceAll("&quot;", '"').replaceAll("&amp;", "&");
/** Open the page of a person as Clockify does. Undefined when Clockify or the calendar failed. */
async function open(world: InvariantWorld, person: Person, day: string) {
  const response = await world.clock.sendComponent(
    `${PAGE}?day=${day}&span=week`,
    { user: person.id } as never,
  );
  if (!response.ok) return undefined;
  const html = await response.text();
  const rows = [...html.matchAll(/<tr[^>]*>(.*?)<\/tr>/gs)].map(
    ([, row = ""]) => ({
      text: row.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "),
      event: unescaped(/name="event"[^>]*value="([^"]*)"/.exec(row)?.[1] ?? ""),
      day: /name="day"[^>]*value="([^"]*)"/.exec(row)?.[1],
      choice: /name="choice"[^>]*value="([^"]*)"/.exec(row)?.[1],
    }),
  );
  return {
    html,
    rows,
    plan: /name="plan"[^>]*value="([^"]*)"/.exec(html)?.[1],
  };
}
const dayText = (at: number) => new Date(at).toISOString().slice(0, 10);
const dayIn = (world: InvariantWorld, week: number) =>
  dayText(run(world).base + week * WEEK + DAY);
const accept = (
  world: InvariantWorld,
  person: Person,
  day: string,
  plan: string,
) =>
  world.action(
    "/actions/accept",
    { day, span: "week", plan },
    { user: person.id },
  );

/** Put an event into the calendar of a person. */
function put(
  world: InvariantWorld,
  person: Person,
  kind: Event["kind"],
  day: number,
) {
  const name = `e${++run(world).count}`;
  const start = {
    single: day + (14 + world.random.int(4)) * HOUR,
    series: day + (14 + world.random.int(4)) * HOUR,
    private: day + 15 * HOUR,
    night: day + 22 * HOUR,
    allDay: day,
  }[kind];
  const length = { allDay: DAY, night: 5 * HOUR }[kind as "night"] ?? HOUR;
  const title = `${kind === "private" ? "Doctor" : "Acme"} ${name} ${kind}`;
  person.events.push({ name, kind, title, start, length, gone: false });
  world.note(`${title} at ${new Date(start).toISOString()}`);
}

const pickPerson = (world: InvariantWorld) =>
  world.random.pick(run(world).people) as Person;
const pickEvent = (world: InvariantWorld, person: Person) =>
  world.random.pick(person.events.filter(({ gone }) => !gone));
/** An entry of an event, about which the person has not decided yet. */
function pickEntry(world: InvariantWorld, person: Person) {
  const found = person.events.flatMap((event) =>
    named(world, person, event).map((entry) => ({
      entry,
      key: occurrenceOf(world, event, Date.parse(entry.timeInterval.start)),
    })),
  );
  return world.random.pick(
    found.filter(({ key }) => !run(world).decided.has(key)),
  );
}
async function asUser(
  world: InvariantWorld,
  person: Person,
  method: string,
  path: string,
  body?: object,
) {
  const response = await world.userFetch(person.id)(
    new Request(`${world.clock.url}/workspaces/${world.workspaceId}${path}`, {
      method,
      headers: { "x-api-key": "local", "content-type": "application/json" },
      ...(body && { body: JSON.stringify(body) }),
    }),
  );
  if (!response.ok)
    throw new Error(`${method} ${path} returned ${response.status}.`);
}

/** Do what must write nothing, and note each entry that changed. */
async function mustNotWrite(
  world: InvariantWorld,
  person: Person,
  what: string,
  work: () => Promise<unknown>,
) {
  const before = entriesOf(world, person.id).map(contentOf).join();
  await work();
  if (entriesOf(world, person.id).map(contentOf).join() !== before)
    run(world).wrong.push(what);
}

/** The local hour and minute of an instant for a person. */
function clockOf(world: InvariantWorld, person: Person, instant: string) {
  const user = (
    world.clock.state.users as {
      id: string;
      settings?: { timeZone?: string };
    }[]
  ).find(({ id }) => id === person.id);
  return new Date(instant).toLocaleTimeString("en-GB", {
    timeZone: user?.settings?.timeZone ?? "UTC",
    timeStyle: "short",
  });
}

/** Whether the entry is what the event says now. */
function matches(
  world: InvariantWorld,
  person: Person,
  event: Event,
  entry: TwinEntry,
) {
  const start = Date.parse(entry.timeInterval.start);
  const length = Date.parse(entry.timeInterval.end ?? "") - start;
  if (
    entry.description !== event.title ||
    entry.projectId !== run(world).project
  )
    return false;
  if (event.kind === "allDay")
    return (
      length === 8 * HOUR &&
      clockOf(world, person, entry.timeInterval.start) === "09:00"
    );
  return (
    length === event.length &&
    (event.kind === "series"
      ? (start - event.start) % WEEK === 0
      : start === event.start)
  );
}

export const invariants = defineInvariants({
  async setup(world) {
    const { state, userId } = world.clock;
    const projects = state.projects as { id: string; name: string }[];
    const users = state.users as { id: string; name: string }[];
    const ids = [userId, users.find(({ name }) => name === "Other User")?.id];
    const people = ids.flatMap((id, index) =>
      id
        ? [
            {
              id,
              address: `https://calendar.example.com/secret-${index}/basic.ics`,
              events: [],
            },
          ]
        : [],
    );
    const today = Math.floor(world.now() / DAY);
    runs.set(world.clock, {
      people,
      project: projects.find(({ name }) => name === "Public Project")?.id ?? "",
      // 1970-01-06 was a Tuesday.
      base: (today - ((((today - 5) % 7) + 7) % 7)) * DAY,
      own: new Map(),
      decided: new Set(),
      leftOut: new Set(),
      wrong: [],
      stale: 0,
      broken: 0,
      count: 0,
    });
    world.outside.answer = ({ path }) => {
      const person = people.find(({ address }) => address.endsWith(path));
      return person ? new Response(fileOf(person)) : 404;
    };
    for (const { id, address } of people) {
      for (const [path, body] of [
        ["connect", { address }],
        ["addRule", { keyword: "Acme", project: run(world).project }],
      ] as const) {
        const response = await world.action(`/actions/${path}`, body, {
          user: id,
        });
        if (!response.ok)
          throw new Error(`${path} returned ${await response.text()}`);
      }
      await world.finished(`workdays-${id}`);
    }
    // Everybody has accepted a week before the run begins, so each later change of an event meets an entry.
    for (const person of people) {
      for (const [index, kind] of (
        ["single", "series", "allDay"] as const
      ).entries())
        put(world, person, kind, run(world).base + index * DAY);
      const day = dayIn(world, 0);
      const page = await open(world, person, day);
      const answer = await accept(world, person, day, page?.plan ?? "");
      const text = await answer.text();
      if (!text.includes("created"))
        throw new Error(`The first accept wrote nothing: ${text}`);
    }
  },
  invariants: [
    {
      name: "no event is in Clockify twice",
      description:
        "Each occurrence of an event has at most one entry, also after it moved, its series moved, an answer was lost or two people pressed at once.",
      check(world) {
        let compared = 0;
        for (const person of run(world).people)
          for (const event of person.events) {
            const seen = new Set<string>();
            for (const entry of named(world, person, event)) {
              compared++;
              const key = occurrenceOf(
                world,
                event,
                Date.parse(entry.timeInterval.start),
              );
              if (seen.has(key))
                return `${event.title} (${key}) has two entries.`;
              seen.add(key);
            }
          }
        world.compared(compared, "an entry of an event");
      },
    },
    {
      name: "an edit in Clockify wins",
      description:
        "An entry that a person changed stays exactly as they left it. One that they deleted does not come back.",
      check(world) {
        const { own, people } = run(world);
        world.compared(own.size, "an entry that a person changed or deleted");
        const entries = people.flatMap(({ id }) => entriesOf(world, id));
        for (const [id, content] of own) {
          const entry = entries.find((item) => item.id === id);
          if ((entry ? contentOf(entry) : null) !== content)
            return `The person left the entry ${id} as ${content}, and it is ${entry ? contentOf(entry) : "gone"}.`;
        }
      },
    },
    {
      name: "an event that a person left out stays out",
      description: "No accept writes an entry for it, also after it moved.",
      check(world) {
        const { leftOut, people } = run(world);
        world.compared(leftOut.size, "an event that a person left out");
        for (const person of people)
          for (const event of person.events)
            for (const entry of named(world, person, event)) {
              const start = Date.parse(entry.timeInterval.start);
              if (leftOut.has(occurrenceOf(world, event, start)))
                return `${event.title} was left out and has an entry.`;
            }
      },
    },
    {
      name: "an event without a rule stays out of Clockify",
      description: "Its title is in no entry, where an admin could read it.",
      check(world) {
        let compared = 0;
        for (const person of run(world).people)
          for (const event of person.events) {
            if (event.kind !== "private") continue;
            compared++;
            if (named(world, person, event).length)
              return `${event.title} has no rule and has an entry.`;
          }
        world.compared(compared, "an event without a rule");
      },
    },
    {
      name: "an old plan and a broken calendar write nothing",
      description:
        "An accept writes only the plan that the person saw. A calendar service that fails, answers HTML or gives half a file changes no entry.",
      check(world) {
        const { wrong, stale, broken } = run(world);
        world.compared(stale, "an accept of an old plan");
        world.compared(broken, "an accept without a whole calendar");
        return wrong[0];
      },
    },
    {
      name: "nobody else sees a calendar",
      description:
        "The page of a person names no event of another person, also when an admin opens it. The database holds no address and no title.",
      async check(world) {
        const { people } = run(world);
        const events = people.flatMap(({ events }) => events);
        world.compared(events.length, "an event of a person");
        for (const person of people) {
          const page = await open(world, person, dayIn(world, 0));
          for (const other of people) {
            if (page?.html.includes(other.address))
              return "A page shows the address of a calendar.";
            const seen =
              other !== person &&
              other.events.find(({ name }) => page?.html.includes(`${name} `));
            if (seen) return `Another person sees ${seen.title}.`;
          }
        }
        for (const table of [
          "calendar_pieces",
          "calendar_people",
          "calendar_rules",
          "clockify_addon_data",
        ]) {
          const rows = JSON.stringify(
            await world.db.run({
              sql: `SELECT * FROM ${table} WHERE workspace_id = ?`,
              params: [world.workspaceId],
            }),
          );
          if (
            rows.includes("calendar.example.com") ||
            events.some(({ title }) => rows.includes(title))
          )
            return `The table ${table} holds an address or a title.`;
        }
      },
    },
  ],
  settled: [
    {
      name: "after the accept each event has its one entry",
      description:
        "When a person accepted every week, each event with a rule has one entry with its title, project and times. An all-day event has a normal working day. A deleted event has none.",
      check(world) {
        let compared = 0;
        for (const person of run(world).people)
          for (const event of person.events) {
            if (event.kind === "private") continue;
            const entries = named(world, person, event);
            const keys = new Set(
              event.gone
                ? []
                : event.kind === "series"
                  ? [0, 1].map((week) =>
                      occurrenceOf(world, event, event.start + week * WEEK),
                    )
                  : [event.name],
            );
            for (const entry of entries) {
              const start = Date.parse(entry.timeInterval.start);
              const key = occurrenceOf(world, event, start);
              if (run(world).decided.has(key)) continue;
              compared++;
              if (!keys.has(key))
                return `${event.title} is not in the calendar and has an entry at ${entry.timeInterval.start}.`;
              if (!matches(world, person, event, entry))
                return `The entry of ${event.title} is ${contentOf(entry)}, and the event is ${JSON.stringify(event)}.`;
              keys.delete(key);
            }
            for (const key of keys)
              if (!run(world).decided.has(key))
                return `${event.title} (${key}) has no entry.`;
          }
        world.compared(compared, "an entry of an accepted event");
      },
    },
  ],
  /** Each person opens every week, looks for entries that Clockify did not confirm, and accepts. */
  async settle(world) {
    await world.advance(5 * MINUTE);
    for (const person of run(world).people)
      for (const week of WEEKS)
        // Each round meets at most one of the faults that still wait.
        for (let round = 0; round < 10; round++) {
          const day = dayIn(world, week);
          const page = await open(world, person, day);
          let again = !page;
          for (const row of page?.rows ?? []) {
            if (row.choice !== "in" || !row.text.includes("did not say"))
              continue;
            const event = person.events.find(({ name }) =>
              row.text.includes(`${name} `),
            );
            const at = Date.parse(row.day ?? day);
            const there =
              event &&
              named(world, person, event).some(
                (entry) =>
                  occurrenceOf(
                    world,
                    event,
                    Date.parse(entry.timeInterval.start),
                  ) === occurrenceOf(world, event, at + 12 * HOUR),
              );
            if (event && there)
              run(world).decided.add(
                occurrenceOf(world, event, at + 12 * HOUR),
              );
            else {
              again = true;
              await world.action(
                "/actions/choose",
                { event: row.event, day: row.day, choice: "in" },
                { user: person.id },
              );
            }
          }
          if (again) continue;
          if (!page?.plan) break;
          await accept(world, person, day, page.plan);
        }
  },
  steps: [
    {
      name: "a person puts an event into their calendar",
      weight: 4,
      run(world) {
        const person = pickPerson(world);
        const kind = world.random.pick([
          "single",
          "single",
          "night",
          "series",
          "series",
          "allDay",
          "private",
        ] as const)!;
        const day = world.random.int(3) * DAY + world.random.int(2) * WEEK;
        put(world, person, kind, run(world).base + day);
      },
    },
    {
      name: "a person changes an event in their calendar",
      weight: 3,
      run(world) {
        const event = pickEvent(world, pickPerson(world));
        if (!event) return;
        const change = world.random.pick([
          "move",
          "move",
          "shorten",
          "rename",
          "delete",
        ]);
        if (change === "delete") event.gone = true;
        else if (change === "rename")
          event.title = event.title.replace(/( new)?$/, " new");
        else if (change === "shorten" && event.kind !== "allDay")
          event.length = 30 * MINUTE;
        else {
          // A series moves as a whole, so each original start changes. A single event can also go to the next week.
          const today = Math.floor(event.start / DAY) * DAY;
          const weekday = (today - run(world).base) % WEEK;
          const next = event.kind === "series" ? 0 : world.random.int(2) * WEEK;
          event.start += world.random.int(3) * DAY - weekday + next;
          // Only the weeks of WEEKS are accepted at the end.
          if (event.start > run(world).base + 2 * WEEK) event.start -= WEEK;
        }
        world.note(
          `${change} ${event.title}: ${new Date(event.start).toISOString()}`,
        );
      },
    },
    {
      name: "a person accepts a week",
      weight: 5,
      async run(world) {
        const person = pickPerson(world);
        const day = dayIn(world, world.random.int(3));
        const page = await open(world, person, day);
        if (!page?.plan) return;
        // A second press at the same time must not write a second entry.
        const presses = world.random.chance(0.2) ? 2 : 1;
        const answers = await Promise.all(
          Array.from({ length: presses }, () =>
            accept(world, person, day, page.plan ?? ""),
          ),
        );
        for (const answer of answers) world.note(await answer.text());
      },
    },
    {
      name: "a person accepts a plan that is old",
      weight: 2,
      async run(world) {
        const person = pickPerson(world);
        const page = await open(world, person, dayIn(world, 0));
        const name = `e${++run(world).count}`;
        // The calendar gets a new event in the week that the person looks at.
        person.events.push({
          name,
          kind: "single",
          title: `Acme ${name} late`,
          start: run(world).base + DAY + 15 * HOUR,
          length: HOUR,
          gone: false,
        });
        if (!page?.plan) return;
        run(world).stale++;
        await mustNotWrite(
          world,
          person,
          "An accept of an old plan wrote.",
          () => accept(world, person, dayIn(world, 0), page.plan ?? ""),
        );
      },
    },
    {
      name: "the calendar service does not give a whole calendar",
      weight: 2,
      async run(world) {
        const person = pickPerson(world);
        const page = await open(world, person, dayIn(world, 0));
        const { answer } = world.outside;
        const half = fileOf(person).slice(0, -20);
        const broken = world.random.pick([
          () => new Response(half),
          () => new Response("<!doctype html><title>Sign in</title>"),
          () => 503,
          () => "broken-body" as const,
        ])!;
        world.outside.answer = broken;
        try {
          run(world).broken++;
          await mustNotWrite(
            world,
            person,
            "An accept without a whole calendar wrote.",
            () =>
              accept(world, person, dayIn(world, 0), page?.plan ?? "nothing"),
          );
        } finally {
          world.outside.answer = answer;
        }
      },
    },
    {
      name: "a person edits or deletes the entry of an event in Clockify",
      weight: 3,
      async run(world) {
        const person = pickPerson(world);
        const { entry, key } = pickEntry(world, person) ?? {};
        if (!entry || !key) return;
        const { own, decided } = run(world);
        decided.add(key);
        if (world.random.chance(0.3)) {
          await asUser(world, person, "DELETE", `/time-entries/${entry.id}`);
          own.set(entry.id, null);
          world.note(`deleted ${entry.description}`);
          return;
        }
        const { start, end } = entry.timeInterval;
        await asUser(world, person, "PUT", `/time-entries/${entry.id}`, {
          start,
          end,
          projectId: entry.projectId,
          description: `${entry.description} by hand`,
        });
        const now = entriesOf(world, person.id).find(
          ({ id }) => id === entry.id,
        );
        if (now) own.set(entry.id, contentOf(now));
        world.note(`edited ${entry.description}`);
      },
    },
    {
      name: "a person leaves an event out",
      weight: 2,
      async run(world) {
        const person = pickPerson(world);
        const page = await open(
          world,
          person,
          dayIn(world, world.random.int(2)),
        );
        const row = world.random.pick(
          page?.rows.filter(({ choice }) => choice === "out") ?? [],
        );
        const event = person.events.find(({ name }) =>
          row?.text.includes(`${name} `),
        );
        if (!row?.day || !event) return;
        const answer = await world.action(
          "/actions/choose",
          { event: row.event, day: row.day, choice: "out" },
          { user: person.id },
        );
        if (!answer.ok) return;
        const key = occurrenceOf(world, event, Date.parse(row.day) + 12 * HOUR);
        run(world).leftOut.add(key);
        run(world).decided.add(key);
        world.note(`left out ${event.title} (${key})`);
      },
    },
  ],
  faults: [
    { kind: "clockify-429" },
    { kind: "proxy-429", operation: "timeEntries.create" },
    { kind: "disconnect-after-write", operation: "timeEntries.create" },
    { kind: "timeout-after-write", operation: "timeEntries.update" },
    { kind: "after-write", operation: "timeEntries.delete" },
    { kind: "before-write", operation: "timeEntries.create" },
    { kind: "server-error", operation: "timeEntries.listForUser" },
  ],
});
