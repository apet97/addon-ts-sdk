import { createHmac } from "node:crypto";
import {
  defineInvariants,
  type InvariantWorld,
  type OutsideAnswer,
  type OutsideCall,
} from "@apet97/clockify-addon-sdk/testing";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const PROJECTS = ["000000000000000000000a03", "000000000000000000000a01"];
const SECRET = "a signing secret with 32 characters or more";

/** What an admin saved, and when. */
interface Save<T> {
  readonly at: number;
  readonly value: T;
}

/** A threshold that a project has reached: the time of the project in the month, and its limit in hours. */
interface Due {
  readonly month: string;
  readonly project: string;
  readonly percent: number;
  readonly time: number;
  readonly limit: number;
}

/** What a run did, and each message that is due, by month, project, percent and limit. */
interface Done {
  /** The time zone of the settings. The admin can live in another one later. */
  readonly timeZone: string;
  /** The hours of each project. 0 removes the limit. */
  readonly limits: Map<string, Save<number>[]>;
  readonly percents: Save<readonly number[]>[];
  readonly due: Map<string, Due>;
  /** The messages that the receiver has. */
  readonly taken: OutsideCall[];
  /** Whether the receiver takes each message and answers with an error. */
  lost: boolean;
  /** What the receiver answers while it takes no message. */
  refuses: OutsideAnswer | undefined;
  /** The path of the address that the admin saved last. */
  path: string;
  /** What an admin does while the next message is on its way. */
  meanwhile: (() => Promise<void>) | undefined;
  /** Whether Clockify gives nothing to the add-on. */
  down: boolean;
  /** Messages that went to an address which was not the saved one. */
  readonly astray: string[];
  /** The time zone that the form offers before the first save. */
  readonly firstZone: string | undefined;
}
const runs = new WeakMap<object, Done>();
const done = (world: InvariantWorld) => runs.get(world.clock)!;

/** The month of an instant in the zone of the settings, worked out here and not by the add-on. */
const monthOf = (world: InvariantWorld, instant: number) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: done(world).timeZone })
    .format(instant)
    .slice(0, 7);

/** What a month has: the last save in this month or before it. */
const inMonth = <T>(
  world: InvariantWorld,
  saves: readonly Save<T>[],
  month: string,
) => saves.filter(({ at }) => monthOf(world, at) <= month).at(-1)?.value;

async function act(world: InvariantWorld, path: string, body: object) {
  const response = await world.action(path, body);
  if (!response.ok)
    throw new Error(
      `${path} answered ${response.status}: ${await response.text()}`,
    );
}

/** Save the settings, with other thresholds or another address or with the present ones. */
async function configure(
  world: InvariantWorld,
  value = done(world).percents.at(-1)!.value,
  path = done(world).path,
) {
  await act(world, "/actions/configure", {
    percents: value.join(", "),
    destination: `https://hooks.example.com${path}`,
    secret: SECRET,
    timeZone: done(world).timeZone,
  });
  done(world).percents.push({ at: world.now(), value });
  done(world).path = path;
}

/** Set the limit of a project. 0 hours removes it. */
async function setLimit(world: InvariantWorld, project: string, hours: number) {
  await act(world, "/actions/limit", { project, hours });
  const { limits } = done(world);
  limits.set(project, [
    ...(limits.get(project) ?? []),
    { at: world.now(), value: hours },
  ]);
}

/** The time of a project in a month, from Clockify's own entries, in milliseconds. */
function timeIn(world: InvariantWorld, month: string, project: string) {
  let used = 0;
  for (const entry of world.clock.state.entries) {
    const { start, end } = entry.timeInterval;
    if (entry.projectId !== project || !end) continue;
    if ((entry.type ?? "REGULAR") !== "REGULAR") continue;
    if (monthOf(world, Date.parse(start)) !== month) continue;
    used += Date.parse(end) - Date.parse(start);
  }
  return used;
}

/** One alert: a month, a project, a percentage and the limit in hours. A new limit starts the month over. */
const alertKey = (
  month: string,
  project: string | undefined,
  percent: number,
  limit: number,
) => `${month} ${project} ${percent} % of ${limit.toFixed(2)}`;

/** Run the hourly check, then note which messages are due for this month and the one before. */
async function check(world: InvariantWorld) {
  const ended = await world.runSchedules();
  const { limits, percents, due } = done(world);
  const month = monthOf(world, world.now());
  const before = new Date(Date.parse(month) - DAY).toISOString().slice(0, 7);
  for (const period of [before, month])
    for (const [project, saves] of limits) {
      const limit = inMonth(world, saves, period);
      if (!limit) continue;
      const time = timeIn(world, period, project);
      for (const percent of inMonth(world, percents, period) ?? []) {
        const key = alertKey(period, project, percent, limit);
        if (time * 100 >= limit * HOUR * percent && !due.has(key))
          due.set(key, { month: period, project, percent, time, limit });
      }
    }
  return ended.find(({ job }) => job === "check")?.status;
}

/** The projects with their labels. Two projects with one name have their client beside it. */
const projectsOf = (world: InvariantWorld) => {
  const projects = world.clock.state.projects as unknown as {
    id: string;
    name: string;
    clientName?: string;
  }[];
  return projects.map(({ id, name, clientName }) => {
    const namesakes = projects.filter((one) => one.name === name);
    return {
      id,
      name:
        namesakes.length > 1 ? `${name} (${clientName || "no client"})` : name,
    };
  });
};
const nameOf = (world: InvariantWorld, project: string) =>
  projectsOf(world).find(({ id }) => id === project)?.name;

/** The page of the add-on, and the cells of each row of the table with this caption. */
async function read(world: InvariantWorld, caption: string) {
  const response = await world.clock.sendComponent("/components/alerts");
  const page = await response.text();
  const table =
    page.split(`<caption>${caption}</caption>`)[1]?.split("</table>")[0] ?? "";
  const rows = [...table.matchAll(/<tr[^>]*>(.*?)<\/tr>/gs)].map(([, row]) =>
    [...row!.matchAll(/<t[hd][^>]*>(.*?)<\/t[hd]>/gs)].map(([, cell]) => cell!),
  );
  return { page, rows: rows.filter(([first]) => first !== "Project") };
}

/** What the page says about the message of each alert, by month, project, percent and limit. */
async function messages(world: InvariantWorld) {
  const { rows } = await read(world, "Alerts, newest first");
  return new Map<string, string>(
    rows.map(([name, month = "", percent = "", hours = "", message = ""]) => {
      const project = projectsOf(world).find((one) => one.name === name);
      const limit = Number(hours.split(" of ")[1]);
      return [alertKey(month, project?.id, parseInt(percent), limit), message];
    }),
  );
}

async function asOwner(
  world: InvariantWorld,
  method: string,
  path: string,
  body?: object,
) {
  const response = await world.userFetch()(
    new Request(`${world.clock.url}/workspaces/${world.workspaceId}/${path}`, {
      method,
      headers: { "x-api-key": "local", "content-type": "application/json" },
      ...(body && { body: JSON.stringify(body) }),
    }),
  );
  if (!response.ok) throw new Error(`${path} returned ${response.status}.`);
  return (await response.json()) as { id: string };
}

const newProject = async (world: InvariantWorld, name: string) =>
  (await asOwner(world, "POST", "projects", { name })).id;

/** Clockify deletes a project only after it is archived. A FREE workspace has no archive, so this sets it directly. */
async function deleteProject(world: InvariantWorld, id: string) {
  const projects = world.clock.state.projects as unknown as {
    id: string;
    archived: boolean;
  }[];
  projects.find((one) => one.id === id)!.archived = true;
  await asOwner(world, "DELETE", `projects/${id}`);
}

/** Clockify keeps the start and the end of an entry in whole seconds. */
const iso = (at: number) =>
  new Date(Math.floor(at / 1000) * 1000).toISOString();

/** A person saves an entry of some hours that starts at an instant. Without hours, it is a running timer. */
async function logTime(
  world: InvariantWorld,
  start: number,
  hours: number | undefined,
  project = world.random.pick(PROJECTS)!,
) {
  const response = await world.userFetch()(
    new Request(
      `${world.clock.url}/workspaces/${world.workspaceId}/time-entries`,
      {
        method: "POST",
        headers: { "x-api-key": "local", "content-type": "application/json" },
        body: JSON.stringify({
          start: iso(start),
          ...(hours && { end: iso(start + hours * HOUR) }),
          description: "Work",
          projectId: project,
        }),
      },
    ),
  );
  if (!response.ok)
    throw new Error(`Saving an entry returned ${response.status}.`);
}

/** The first instant after the month of an instant, in the zone of the settings, searched in steps of 15 minutes. */
function monthEnd(world: InvariantWorld, instant = world.now()) {
  const month = monthOf(world, instant);
  let end = Math.floor(instant / DAY) * DAY;
  while (monthOf(world, end + DAY) === month) end += DAY;
  while (monthOf(world, end) === month) end += HOUR / 4;
  return end;
}

/** Wait until the month has 30 minutes left, so that the next check runs in the next month. */
const toMonthEnd = (world: InvariantWorld) =>
  world.advance(Math.max(0, monthEnd(world) - HOUR / 2 - world.now()));

/** On the first day of the next month, a project reaches each threshold at once, so the next check has several messages. */
async function reachEach(world: InvariantWorld) {
  const project = world.random.pick(PROJECTS)!;
  await toMonthEnd(world);
  await world.advance(DAY);
  await setLimit(world, project, 6);
  await logTime(world, world.now() - 6 * HOUR, 6, project);
}

export const invariants = defineInvariants({
  runs: 6,
  length: 8,
  // Every second run starts on the first day of a month, where the zones disagree about the month.
  emulator: (seed) => (seed % 2 ? { now: "2026-07-01T09:00:00.000Z" } : {}),
  async setup(world) {
    const { page } = await read(world, "Limits for each month");
    const state: Done = {
      timeZone: world.setting.timeZone,
      limits: new Map(),
      percents: [],
      due: new Map(),
      taken: [],
      lost: false,
      refuses: undefined,
      path: "/clockify",
      meanwhile: undefined,
      down: false,
      astray: [],
      firstZone: / name="timeZone"[^>]* value="([^"]*)"/.exec(page)?.[1],
    };
    runs.set(world.clock, state);
    world.outside.answer = async (call) => {
      if (call.path !== state.path)
        state.astray.push(`${call.path}, not to ${state.path}`);
      const { meanwhile } = state;
      state.meanwhile = undefined;
      await meanwhile?.();
      if (state.refuses) return state.refuses;
      state.taken.push(call);
      return state.lost ? 503 : 200;
    };
    await configure(world, [50, 80, 100]);
    // An entry of 3 hours reaches 50 % of the first limit exactly.
    await setLimit(world, PROJECTS[0]!, 6);
    await setLimit(world, PROJECTS[1]!, 7.5);
    const deleted = await newProject(world, "Short job");
    await setLimit(world, deleted, 10);
    await deleteProject(world, deleted);
    // Entries in the last hour of this month and at the first instant of the next one, and a timer that runs.
    const end = monthEnd(world);
    await logTime(world, end - HOUR, 1, PROJECTS[1]);
    await logTime(world, end, 1, PROJECTS[1]);
    await logTime(world, world.now() - HOUR, undefined, PROJECTS[0]);
  },
  /** While Clockify is down, the client reads again a few times. The header keeps these pauses short. */
  transport: async (request, next, world) =>
    runs.get(world.clock)?.down
      ? Response.json(
          { message: "Down" },
          { status: 503, headers: { "retry-after": "0" } },
        )
      : next(request),
  invariants: [
    {
      name: "each threshold of a limit that is reached sends one message in a month",
      description:
        "After an hourly check, each threshold that the hours of a project have reached in this month or in the month before has one alert. When an admin changes the limit, its thresholds count again. The receiver has its message once, with the name of the project, these hours and the limit, or the page says why not. A month is compared with the limit and the thresholds that it had. The same holds after a crash. No other threshold has a message, and a project without a limit has none. After a wrong address, a save starts each message over.",
      async check(world) {
        const { due, taken } = done(world);
        world.compared(due.size, "a threshold that is reached");
        const sent = new Set<string>();
        for (const { body } of taken) {
          const { month, project, threshold, hours, limitHours } =
            JSON.parse(body);
          const key = alertKey(month, project.id, threshold, limitHours);
          if (sent.has(key)) return `The receiver has two messages for ${key}.`;
          sent.add(key);
          const said = `${hours} of ${limitHours} hours for ${project.name}`;
          const alert = due.get(key);
          const right =
            alert &&
            `${alert.time / HOUR} of ${alert.limit} hours for ${nameOf(world, alert.project)}`;
          if (said !== right)
            return `The message for ${key} says ${said}. Due: ${right}.`;
        }
        const page = await messages(world);
        for (const key of due.keys()) {
          const message = page.get(key) ?? "";
          if (!done(world).refuses && message.includes("HTTP 404"))
            return `An admin saved the address again, and the message for ${key} still waits: "${message}".`;
          const right = sent.has(key)
            ? /^(Delivered|Sent, without a confirmation)/
            : /^(Waits|Refused: The receiver answered HTTP 422|Sent, without a confirmation)/;
          if (!right.test(message))
            return `The receiver has ${sent.has(key) ? "the" : "no"} message for ${key}, and the page says "${message}".`;
        }
      },
    },
    {
      name: "each message is signed and has its own ID",
      description:
        "The signature is the HMAC-SHA256 of the time and the body, with the secret that the admin typed.",
      check(world) {
        const { taken } = done(world);
        world.compared(taken.length, "a message that the receiver has");
        const ids = taken.map(({ headers }) => headers.get("idempotency-key"));
        if (new Set(ids).size !== taken.length)
          return "Two messages have one ID.";
        for (const { headers, body } of taken) {
          const signature = headers.get("x-alert-signature") ?? "";
          const time = /^t=(\d+),/.exec(signature)?.[1];
          const mac = createHmac("sha256", SECRET)
            .update(`${time}.${body}`)
            .digest("hex");
          if (signature !== `t=${time},v1=${mac}`)
            return `A message has the signature "${signature}".`;
        }
      },
    },
    {
      name: "each message goes to the address that is saved when it is sent",
      description:
        "An admin can save another address while the add-on sends. The messages after that go to the new one.",
      check(world) {
        const { taken, astray } = done(world);
        world.compared(taken.length, "a message that the receiver has");
        if (astray.length) return `A message went to ${astray[0]}.`;
      },
    },
    {
      name: "the form first offers the time zone of the admin",
      description:
        "A month has the days of one time zone. Without this, an admin who does not look at the field counts the months of another place.",
      check(world) {
        const { firstZone, timeZone } = done(world);
        world.compared(1, "a form with a time zone");
        if (firstZone !== timeZone)
          return `Before the first save, the form offers the zone ${firstZone}. The admin has ${timeZone}.`;
      },
    },
    {
      name: "the page shows each limit as the admin set it",
      description:
        "A limit can have a fraction, such as 7.5 hours. The form offers each project by its name, and with its client when two projects have one name. A project that somebody deleted in Clockify has no line, because nobody can choose it to remove its limit.",
      async check(world) {
        const { page, rows } = await read(world, "Limits for each month");
        const shown = rows.map((cells) => cells.join(": ")).sort();
        const wanted = [...done(world).limits]
          .map(([project, saves]) => [project, saves.at(-1)!.value] as const)
          .filter(([project, hours]) => hours > 0 && nameOf(world, project))
          .map(([project, hours]) => `${nameOf(world, project)}: ${hours}`)
          .sort();
        world.compared(wanted.length, "a project with a limit");
        if (shown.join() !== wanted.join())
          return `The page shows [${shown.join()}], set are [${wanted.join()}].`;
        // A short list shows as radio buttons, and a long one as a select list.
        const offered = new Map(
          [
            ...page.matchAll(/ value="(\w+)"[^>]*>(?:<label[^>]*>)?([^<]+)/g),
          ].map(([, id, name]) => [id, name]),
        );
        for (const { id, name } of projectsOf(world))
          if (offered.get(id) !== name)
            return `The form does not offer the project ${name}.`;
      },
    },
    {
      name: "the page lists each alert with its hours",
      async check(world) {
        const { rows } = await read(world, "Alerts, newest first");
        const shown = rows.map((cells) => cells.slice(0, 4).join(" ")).sort();
        const wanted = [...done(world).due.values()]
          .map(
            ({ month, project, percent, time, limit }) =>
              `${nameOf(world, project)} ${month} ${percent} % ${(time / HOUR).toFixed(2)} of ${limit.toFixed(2)}`,
          )
          .sort();
        world.compared(wanted.length, "an alert");
        if (shown.join() !== wanted.join())
          return `The page lists [${shown.join()}], due are [${wanted.join()}].`;
      },
    },
  ],
  async settle(world) {
    done(world).lost = false;
    // A receiver can ask the add-on to wait for up to two hours.
    for (let hour = 0; hour < 4; hour++) await check(world);
  },
  settled: [
    {
      name: "no message waits when the receiver works",
      async check(world) {
        const shown = await messages(world);
        world.compared(shown.size, "an alert");
        for (const [key, message] of shown)
          if (message.startsWith("Waits")) return `${key}: ${message}`;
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
        await logTime(world, start, hours);
        await check(world);
      },
    },
    {
      name: "a person logs time after the last check of a month",
      weight: 2,
      async run(world) {
        await toMonthEnd(world);
        await logTime(world, world.now() - 6 * HOUR, 6);
        await check(world);
      },
    },
    {
      name: "a person logs time for the month before, and the add-on ran at its end or not",
      weight: 3,
      async run(world) {
        await toMonthEnd(world);
        const lastDay = world.now() - DAY;
        // 31 days before the last day of a month is a day of the month before it.
        const firstInstant = monthEnd(world, lastDay - 31 * DAY);
        if (world.random.chance(0.5)) await check(world);
        await world.advance((1 + world.random.int(25)) * DAY);
        await logTime(world, world.random.pick([lastDay, firstInstant])!, 6);
        await check(world);
      },
    },
    {
      name: "an admin lowers a limit and the thresholds after the month has ended",
      weight: 2,
      async run(world) {
        const project = world.random.pick(PROJECTS)!;
        await setLimit(world, project, 100);
        await logTime(world, world.now() - 5 * HOUR, 5, project);
        await toMonthEnd(world);
        await check(world);
        await setLimit(world, project, 5);
        await configure(world, [1, 50]);
        await check(world);
      },
    },
    {
      name: "an admin changes a limit",
      weight: 2,
      async run(world) {
        const project = world.random.pick(PROJECTS)!;
        // Also a limit that the hours reach exactly, and in the last minutes of a month.
        if (world.random.chance(0.3)) await toMonthEnd(world);
        const month = monthOf(world, world.now());
        const exact = timeIn(world, month, project) / HOUR;
        await setLimit(world, project, world.random.pick([7.5, 20, exact])!);
        await check(world);
      },
    },
    {
      name: "an admin raises a limit that is reached, and the hours reach the new one too",
      weight: 2,
      async run(world) {
        const project = world.random.pick(PROJECTS)!;
        await logTime(world, world.now() - 3 * HOUR, 3, project);
        for (const hours of [2, 3]) {
          await setLimit(world, project, hours);
          await check(world);
        }
      },
    },
    {
      name: "an admin removes a limit",
      async run(world) {
        await setLimit(world, world.random.pick(PROJECTS)!, 0);
        await check(world);
      },
    },
    {
      name: "an admin changes the thresholds",
      async run(world) {
        if (world.random.chance(0.5)) await toMonthEnd(world);
        if (world.random.chance(0.5)) await check(world);
        await configure(world, world.random.pick([[25, 100], [90], [10, 50]])!);
        await check(world);
      },
    },
    {
      name: "an admin saves another address while the messages go out",
      async run(world) {
        await reachEach(world);
        done(world).meanwhile = () =>
          configure(world, undefined, `/moved/${world.now()}`);
        await check(world);
      },
    },
    {
      name: "the receiver starts to lose its answers, or answers again",
      weight: 2,
      run(world) {
        const state = done(world);
        state.lost = !state.lost;
      },
    },
    {
      name: "the receiver is busy",
      async run(world) {
        await reachEach(world);
        done(world).refuses = 429;
        await check(world);
        done(world).refuses = undefined;
        // The message that was refused goes after those that were not tried yet.
        await check(world);
        await check(world);
      },
    },
    {
      name: "the address is wrong until an admin saves it again",
      weight: 2,
      async run(world) {
        await reachEach(world);
        // The receiver also asks to wait, so only the save starts the message over before the next check.
        done(world).refuses = { status: 404, retryAfter: 6 * 3_600 };
        await check(world);
        await configure(world);
        done(world).refuses = undefined;
        await check(world);
      },
    },
    {
      name: "Clockify is down while the check runs",
      async run(world) {
        const says = async () =>
          / failed, so alerts can be missing/.test(
            (await read(world, "")).page,
          );
        done(world).down = true;
        await world.runSchedules();
        done(world).down = false;
        if (!(await says()))
          throw new Error("The page does not say that the last check failed.");
        if ((await check(world)) === "succeeded" && (await says()))
          throw new Error("The last check is right, and the page says no.");
      },
    },
    {
      name: "the process dies and starts again",
      run: (world) => world.restart({ crash: true, laterMs: 5 * 60_000 }),
    },
  ],
});
