/**
 * What the audit must be right about, checked with checkInvariants of @apet97/clockify-addon-sdk/testing against the
 * Clockify twin. The owner saves, times, changes, deletes and restores entries, and changes what the workspace
 * requires. After the backfill, both pages must name exactly the entries that Clockify holds without a required field.
 */
import {
  defineInvariants,
  type InvariantWorld,
} from "@apet97/clockify-addon-sdk/testing";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** The page and the settings speak of the last 30 days. */
const WINDOW_DAYS = 30;
const PROJECT = "00000000000000000000a001";

interface TwinEntry {
  readonly id: string;
  readonly userId: string;
  readonly projectId?: string | null;
  readonly description?: string | null;
  readonly billable?: boolean;
  readonly timeInterval: {
    readonly start: string;
    readonly end?: string | null;
  };
}

type Required = { forceProjects?: boolean; forceDescription?: boolean };
const settingsOf = (world: InvariantWorld) => world.clock.settings as Required;
const entriesOf = (world: InvariantWorld) =>
  world.clock.state.entries as readonly TwinEntry[];

/** The entries each run deleted, for a later restore. */
const deleted = new WeakMap<object, string[]>();

/** Send a request as the owner. A refusal by Clockify, such as a missing required field, is an answer. */
async function send(
  world: InvariantWorld,
  method: string,
  path: string,
  body?: unknown,
) {
  const response = await world.userFetch()(
    new Request(`${world.clock.url}/workspaces/${world.workspaceId}${path}`, {
      method,
      headers: { "x-api-key": "local", "content-type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    }),
  );
  if (response.status > 499)
    throw new Error(
      `${method} ${path} returned ${response.status}: ${await response.text()}`,
    );
  world.note(`${method} ${path}: ${response.status}`);
}

/** Clockify keeps the start and the end of an entry in whole seconds. */
const iso = (at: number) =>
  new Date(Math.floor(at / 1000) * 1000).toISOString();
/** What a person fills in, or leaves out. */
const filled = ({ random }: InvariantWorld) => ({
  description: random.chance(0.5) ? `Task ${random.int(100)}` : "",
  projectId: random.chance(0.5) ? PROJECT : null,
});
const change = (world: InvariantWorld, entry: TwinEntry, body: object) =>
  send(world, "PUT", `/time-entries/${entry.id}`, {
    start: entry.timeInterval.start,
    end: entry.timeInterval.end,
    billable: entry.billable ?? false,
    description: entry.description ?? "",
    projectId: entry.projectId ?? null,
    ...body,
  });
const finished = (world: InvariantWorld) =>
  entriesOf(world).filter((entry) => entry.timeInterval.end);
/** The finished entries that the steps made. The harness has entries of other people beside them. */
const own = (world: InvariantWorld) =>
  finished(world).filter(({ id }) => !world.everyday(id));

/** The start of the days that the backfill reads. The add-on checks an older entry only when it changes. */
const windowStart = (world: InvariantWorld) => world.now() - WINDOW_DAYS * DAY;

/** The finished entries since an instant that lack a field the workspace requires. */
function missing(world: InvariantWorld, since = windowStart(world)) {
  const { forceProjects, forceDescription } = settingsOf(world);
  return finished(world)
    .filter((entry) => Date.parse(entry.timeInterval.start) >= since)
    .map((entry) => ({
      entry,
      lacks: [
        ...(forceProjects && !entry.projectId ? ["project"] : []),
        ...(forceDescription && !entry.description?.trim()
          ? ["description"]
          : []),
      ],
    }))
    .filter(({ lacks }) => lacks.length);
}

/** The text of a page. A page that met an incomplete list of Clockify says so, and a person opens it again. */
async function text(world: InvariantWorld, path: string) {
  const open = async () => {
    const response = await world.clock.sendComponent(path);
    return { status: response.status, body: await response.text() };
  };
  let page = await open();
  if (page.status === 500 && page.body.includes("answer was not complete")) {
    world.note(`${path}: a list of Clockify was not complete`);
    page = await open();
  }
  if (page.status !== 200)
    throw new Error(`${path} returned ${page.status}: ${page.body}`);
  return page.body;
}

export const auditInvariants = defineInvariants({
  // Twelve seeds have each plan, zone, currency and role at least once.
  runs: 12,
  emulator: {
    seed: {
      projects: [
        {
          id: PROJECT,
          name: "Site",
          clientId: "",
          billable: true,
          public: true,
          archived: false,
          color: "#03a9f4",
          template: false,
        },
      ],
      entries: [],
    },
  },
  // The twin has entries of its own, without a rate or a source in this file.
  setup(world) {
    const entries = world.clock.state.entries as { id: string }[];
    entries.splice(
      0,
      Infinity,
      ...entries.filter(({ id }) => world.everyday(id)),
    );
  },
  steps: [
    {
      name: "the owner saves an entry",
      weight: 4,
      run(world) {
        const start = world.clock.now() - (1 + world.random.int(200)) * HOUR;
        return send(world, "POST", "/time-entries", {
          start: iso(start),
          end: iso(start + 30 * MINUTE),
          billable: false,
          ...filled(world),
        });
      },
    },
    {
      name: "the owner starts or stops the timer",
      weight: 2,
      run(world) {
        const running = entriesOf(world).some(
          (entry) => !entry.timeInterval.end && !world.everyday(entry.id),
        );
        const at = iso(world.clock.now());
        return running
          ? send(world, "PATCH", `/user/${world.clock.userId}/time-entries`, {
              end: at,
            })
          : send(world, "POST", "/time-entries", {
              start: at,
              billable: false,
              ...filled(world),
            });
      },
    },
    {
      name: "the owner changes an entry",
      weight: 2,
      run(world) {
        const entry = world.random.pick(own(world));
        const { description } = filled(world);
        return entry && change(world, entry, { description });
      },
    },
    {
      name: "the owner clears a description and writes it back",
      async run(world) {
        const entry = world.random.pick(
          own(world).filter(({ description }) => description),
        );
        if (!entry) return;
        const { description } = entry;
        await change(world, entry, { description: "" });
        await change(world, entry, { description });
      },
    },
    {
      name: "the owner deletes an entry",
      async run(world) {
        const entry = world.random.pick(own(world));
        if (!entry) return;
        await send(world, "DELETE", `/time-entries/${entry.id}`);
        deleted.set(world.clock, [
          ...(deleted.get(world.clock) ?? []),
          entry.id,
        ]);
      },
    },
    {
      name: "the owner restores a deleted entry",
      async run(world) {
        const timeEntryId = deleted.get(world.clock)?.pop();
        if (!timeEntryId) return;
        const twin = world.clock as unknown as {
          act(name: string, input: object): Promise<unknown>;
        };
        await twin.act("timeEntries.restore", { timeEntryId });
        world.note(`restored ${timeEntryId}`);
      },
    },
    {
      name: "the owner changes what the workspace requires",
      run(world) {
        const settings = settingsOf(world);
        const field = world.random.pick([
          "forceProjects",
          "forceDescription",
        ] as const)!;
        settings[field] = !settings[field];
        world.note(`${field}: ${settings[field]}`);
      },
    },
    {
      name: "the add-on's process restarts",
      run: (world) => world.restart({ crash: world.random.chance(0.5) }),
    },
  ],
  faults: [
    { kind: "webhook-lost" },
    { kind: "webhook-repeat" },
    { kind: "clockify-429", operation: "workspaces.get", retryAfter: 0 },
    { kind: "server-error", operation: "timeEntries.listForUser" },
    { kind: "partial-page", operation: "timeEntries.listForUser" },
    { kind: "partial-page", operation: "users.list" },
  ],
  async settle(world) {
    // Past the time for which a webhook wins over the list that the backfill reads.
    await world.advance(HOUR);
    // A backfill that meets a short page or a failure ends as failed and changes nothing more. A person starts it again.
    let state: string | undefined;
    for (let attempt = 0; attempt < 5 && state !== "succeeded"; attempt++) {
      const started = await world.action("/actions/backfill");
      const { subjectId } = (await started.json()) as { subjectId?: string };
      if (!subjectId)
        throw new Error(`The backfill did not start: ${started.status}.`);
      state = await world.finished(subjectId);
      world.note(`backfill: ${state}`);
    }
    if (state !== "succeeded") throw new Error(`The backfill ended ${state}.`);
  },
  invariants: [
    {
      name: "the pages answer in every world",
      async check(world) {
        await text(world, "/components/audit");
        await text(world, "/settings");
        world.compared(2, "a page");
      },
    },
  ],
  settled: [
    {
      name: "the settings count the last 30 days of entries without a required field, and at most all such entries",
      delivered: true,
      async check(world) {
        const page = await text(world, "/settings");
        const count = missing(world).length;
        world.compared(count, "an entry without a required field");
        const shown = Number(
          /(\d+) entries miss a required field\./.exec(page)?.[1],
        );
        const older = missing(world, 0).length - count;
        if (!(shown >= count && shown <= count + older))
          return `Clockify holds ${count} such entries of the last ${WINDOW_DAYS} days and ${older} older ones, but the page is ${page}`;
      },
    },
    {
      name: "the owner's page names each entry and what it lacks",
      delivered: true,
      async check(world) {
        const page = await text(world, "/components/audit");
        const lines = [...page.matchAll(/([^\s>]+) · [^<]* · missing ([^<]+)/g)]
          .filter(([, start]) => Date.parse(start!) >= windowStart(world))
          .map(([, start, lacks]) => `${Date.parse(start!)} ${lacks}`)
          .sort();
        const expected = missing(world)
          .filter(({ entry }) => entry.userId === world.clock.userId)
          .map(
            ({ entry, lacks }) =>
              `${Date.parse(entry.timeInterval.start)} ${lacks.join(", ")}`,
          )
          .sort();
        world.compared(expected.length, "an entry without a required field");
        if (lines.join("\n") !== expected.join("\n"))
          return `The page names\n${lines.join("\n")}\nbut Clockify holds\n${expected.join("\n")}`;
      },
    },
  ],
});
