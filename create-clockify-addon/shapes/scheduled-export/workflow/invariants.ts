import {
  defineInvariants,
  type InvariantUser,
  type InvariantWorld,
} from "@apet97/clockify-addon-sdk/testing";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const DAYS = 3;
const MEMBER = "0000000000000000000000b2";
/** Text that a spreadsheet would run, and text that needs quotes. */
const TEXTS = ["=1+1", 'Say "hi", twice', "Work"];

/** What a run did: the export with its address, the old ones, and what the admin who made the export is now. */
interface Done {
  feed: string | undefined;
  url: string;
  /** The time zone that the admin gave the export. The admin can live in another one later. */
  timeZone: string;
  readonly old: string[];
  maker: "an admin" | "a member" | "gone";
  /** Whether Clockify does not give the add-on its list of people. */
  down: boolean;
}
const runs = new WeakMap<object, Done>();
const done = (world: InvariantWorld) => runs.get(world.clock)!;

async function act(world: InvariantWorld, path: string, body: object) {
  const response = await world.action(path, body);
  if (!response.ok) throw new Error(`${path} answered ${response.status}.`);
  return (await response.json()) as {
    feed: string;
    url: string;
    message: string;
  };
}

async function create(world: InvariantWorld) {
  const { timeZone } = world.setting;
  const made = await act(world, "/actions/create", {
    name: "Payroll",
    days: DAYS,
    timeZone,
  });
  return { ...made, timeZone };
}

const fetchFile = (world: InvariantWorld, url: string) =>
  world.app.fetchHandler(new Request(url));

/** The records of a CSV text. */
function records(text: string) {
  return [...text.matchAll(/((?:"(?:[^"]|"")*"|[^"\n])*)\n/g)].map(([, line]) =>
    [...line!.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map(
      ([, quoted, plain]) => quoted?.replaceAll('""', '"') ?? plain!,
    ),
  );
}

/** The calendar day of an instant in the zone of the export, worked out here and not by the add-on. */
const dayOf = (world: InvariantWorld, instant: number) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: done(world).timeZone,
  }).format(instant);

/** The first instant of the day a number of days before today in that zone, searched in steps of 15 minutes. */
function startOf(world: InvariantWorld, daysAgo: number) {
  const noon = Date.parse(dayOf(world, world.now())) + DAY / 2 - daysAgo * DAY;
  const day = new Date(noon).toISOString().slice(0, 10);
  let at = noon - 26 * HOUR;
  while (dayOf(world, at) < day) at += HOUR / 4;
  return at;
}

/** The label of a person. Two people with one name have their email address beside it. */
function personName(users: readonly InvariantUser[], id: string) {
  const user = users.find((item) => item.id === id);
  if (!user) return id;
  const namesakes = users.filter(({ name }) => name === user.name);
  return namesakes.length > 1 ? `${user.name} (${user.email})` : user.name;
}

/** The label of a project. Two projects with one name have their client beside it. */
function projectName(world: InvariantWorld, id: string | null | undefined) {
  const { projects } = world.clock.state;
  const project = projects.find((item) => item.id === id);
  if (!project) return "";
  const { name, clientName } = project;
  const namesakes = projects.filter((item) => item.name === name);
  return namesakes.length > 1 ? `${name} (${clientName || "no client"})` : name;
}

/** The lines that the file must have, from the twin's own entries. */
function expected(world: InvariantWorld) {
  const { users, entries } = world.clock.state;
  const today = dayOf(world, world.now());
  const first = new Date(Date.parse(today) - DAYS * DAY)
    .toISOString()
    .slice(0, 10);
  return entries
    .filter(({ type, timeInterval: { start, end } }) => {
      const day = dayOf(world, Date.parse(start));
      return (
        end && (type ?? "REGULAR") === "REGULAR" && day >= first && day < today
      );
    })
    .map(({ userId, projectId, description, timeInterval }) => {
      const start = Date.parse(timeInterval.start);
      const text = description ?? "";
      return [
        dayOf(world, start),
        personName(users, userId),
        projectName(world, projectId),
        text.startsWith("=") ? `'${text}` : text,
        String(
          Number(((Date.parse(timeInterval.end!) - start) / HOUR).toFixed(6)),
        ),
      ];
    });
}

const sorted = (rows: readonly (readonly string[])[]) =>
  rows
    .map((row) => JSON.stringify(row))
    .sort()
    .join("\n");

export const invariants = defineInvariants({
  // One run for each time zone that the seeds take in turn.
  runs: 6,
  length: 5,
  emulator: (seed, { now }) => ({
    seed: {
      entries: Array.from({ length: 9 }, (_, index) => {
        // Every 11 hours, so that some entries lie on each side of the first and the last day.
        const start =
          (Math.floor(Date.parse(now) / HOUR) - 1 - index * 11 - (seed % 5)) *
          HOUR;
        return {
          id: `5eed0000000000000000000${index}`,
          userId: index % 2 ? MEMBER : "000000000000000000000002",
          type: index === 4 ? "BREAK" : "REGULAR",
          projectId: index % 3 ? "000000000000000000000a03" : null,
          billable: false,
          description: TEXTS[index % TEXTS.length],
          tagIds: [],
          timeInterval: {
            start: new Date(start).toISOString(),
            // One timer still runs.
            end: index === 5 ? null : new Date(start + HOUR / 6).toISOString(),
          },
        };
      }),
    },
  }),
  /** Clockify's list of people shows whether the admin who made the export still is one. */
  async transport(request, next, world) {
    const answer = await next(request);
    const { pathname } = new URL(request.url);
    const { maker = "an admin", down } = runs.get(world.clock) ?? {};
    // The header keeps the pauses short, after which the client reads again.
    if (pathname.endsWith("/users") && down)
      return Response.json(
        { message: "Down" },
        { status: 503, headers: { "retry-after": "0" } },
      );
    if (!pathname.endsWith("/users") || maker === "an admin") return answer;
    const users = (await answer.json()) as { id: string }[];
    return Response.json(
      maker === "gone"
        ? users.filter(({ id }) => id !== world.clock.userId)
        : users.map((user) =>
            user.id === world.clock.userId ? { ...user, roles: [] } : user,
          ),
      { headers: { "last-page": answer.headers.get("last-page") ?? "true" } },
    );
  },
  async setup(world) {
    runs.set(world.clock, {
      ...(await create(world)),
      old: [],
      maker: "an admin",
      down: false,
    });
    // One entry starts at the first instant of the days in the file, and one at the instant at which they are over.
    for (const daysAgo of [DAYS, 0]) {
      const start = startOf(world, daysAgo);
      const saved = await world.userFetch()(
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
              end: new Date(start + HOUR).toISOString(),
              description: "At midnight",
            }),
          },
        ),
      );
      if (!saved.ok)
        throw new Error(`Saving an entry returned ${saved.status}.`);
    }
  },
  invariants: [
    {
      name: "the file has exactly the finished entries of its days",
      description:
        "Each fetch gives one line for each finished working entry of the last full days in the zone of the export, oldest day first. The hours are exact enough to add up. A text that a spreadsheet would run has an apostrophe.",
      async check(world) {
        const { feed, url, maker } = done(world);
        if (!feed || maker !== "an admin") return;
        const response = await fetchFile(world, url);
        if (response.status !== 200)
          return `The address answered ${response.status}.`;
        const [header, ...lines] = records(await response.text());
        if (header?.join() !== "date,user,project,description,hours")
          return `The header is ${header?.join()}.`;
        const wanted = expected(world);
        world.compared(wanted.length, "a finished entry of the last days");
        if (sorted(lines) !== sorted(wanted))
          return `The file has\n${sorted(lines)}\nClockify has\n${sorted(wanted)}`;
        const days = lines.map(([day]) => day!).join(", ");
        if (days !== days.split(", ").sort().join(", "))
          return `The days of the file are not in their order: ${days}.`;
      },
    },
    {
      name: "only the current address of an admin's export gives data",
      description:
        "A replaced or a removed address gives nothing, and no address does while the admin who made the export has lost the role or has left the workspace.",
      async check(world) {
        const { feed, url, maker, old } = done(world);
        const open = feed && maker === "an admin";
        const closed = [...old, ...(open ? [] : [url])];
        world.compared(closed.length, "a closed address");
        for (const address of closed) {
          const response = await fetchFile(world, address);
          if (
            response.status < 400 ||
            (await response.text()).includes("date,")
          )
            return `A closed address answered ${response.status}.`;
        }
      },
    },
    {
      name: "the form offers the time zone of the admin",
      description:
        "An export has the days of one time zone. Without this, an admin who does not look at the field gets the days of another place.",
      async check(world) {
        const response = await world.clock.sendComponent("/components/exports");
        const zone = / name="timeZone"[^>]* value="([^"]*)"/.exec(
          await response.text(),
        )?.[1];
        world.compared(1, "a form with a time zone");
        if (zone !== world.setting.timeZone)
          return `The form offers the zone ${zone}. The admin has ${world.setting.timeZone}.`;
      },
    },
    {
      name: "the page says who made an export",
      description:
        "The page shows the name of the admin, or that this person has left the workspace. Nobody can ask an ID why an address gives nothing.",
      async check(world) {
        const { feed, maker } = done(world);
        if (!feed) return;
        world.compared(1, "an export");
        const response = await world.clock.sendComponent("/components/exports");
        const page = await response.text();
        const { users } = world.clock.state;
        const name =
          maker === "gone"
            ? "Someone who left the workspace"
            : users.find(({ id }) => id === world.clock.userId)!.name;
        const cells = [...page.matchAll(/<td[^>]*>(.*?)<\/td>/gs)];
        if (!cells.some(([, cell]) => cell === name))
          return `No cell of the page says "${name}": ${cells.map(([, cell]) => cell).join(" | ")}`;
      },
    },
    {
      name: "an admin picks an export by its name",
      description:
        "The forms for a new address and for a removal offer each export by name. Whoever copies one of two similar IDs by hand can stop the export of another tool, and that address does not come back.",
      async check(world) {
        const { feed } = done(world);
        const response = await world.clock.sendComponent("/components/exports");
        const page = await response.text();
        for (const action of ["rotate", "revoke"]) {
          const form = new RegExp(
            `<form[^>]* action="/actions/${action}".*?</form>`,
            "s",
          ).exec(page)?.[0];
          world.compared(1, "a form for one export");
          const offered = [
            ...(form ?? "").matchAll(
              / value="([^"]+)"[^>]*><label[^>]*>(.*?)<\/label>/gs,
            ),
          ].map(([, id, name]) => `${name} is ${id}`);
          const wanted = feed ? [`Payroll is ${feed}`] : [];
          if (offered.join() !== wanted.join() || Boolean(form) !== !!feed)
            return `The form ${action} offers [${offered.join()}], and the exports are [${wanted.join()}].`;
        }
      },
    },
  ],
  steps: [
    {
      name: "an admin issues a new address",
      async run(world) {
        const state = done(world);
        if (!state.feed) return;
        const { url, message } = await act(world, "/actions/rotate", {
          feed: state.feed,
        });
        if (message.includes("gives no data") === (state.maker === "an admin"))
          throw new Error(`The maker is now ${state.maker}: ${message}`);
        state.old.push(state.url);
        state.url = url;
      },
    },
    {
      name: "Clockify is down while an admin asks for a new address",
      async run(world) {
        const state = done(world);
        if (!state.feed) return;
        state.down = true;
        const { ok } = await world.action("/actions/rotate", {
          feed: state.feed,
        });
        state.down = false;
        // The old address goes on, as the next rule reads.
        if (ok) throw new Error("The admin got an address.");
      },
    },
    {
      name: "an admin removes the export, or makes it again",
      async run(world) {
        const state = done(world);
        if (state.feed) {
          await act(world, "/actions/revoke", { feed: state.feed });
          state.feed = undefined;
        } else {
          state.old.push(state.url);
          Object.assign(state, await create(world));
        }
      },
    },
    {
      name: "the admin loses the role, leaves or is an admin again",
      run(world) {
        const state = done(world);
        const others = (["an admin", "a member", "gone"] as const).filter(
          (maker) => maker !== state.maker,
        );
        state.maker = world.random.pick(others)!;
        world.note(`now ${state.maker}`);
      },
    },
    { name: "a day passes", run: (world) => world.advance(DAY) },
  ],
});
