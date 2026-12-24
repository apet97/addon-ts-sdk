import {
  defineInvariants,
  type InvariantWorld,
} from "@apet97/clockify-addon-sdk/testing";
import { policy } from "@apet97/clockify115-sdk/behavior";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** How long each row lasts, as the file says it and in milliseconds. */
const DURATION = "1:05:30";
const LENGTH = 3_930_000;
/** The other length of a row that somebody corrected in the file after its import. */
const CORRECTED = "1:10:30";
const EMAIL = "mock@example.com";
const OTHER_MEMBER = "0000000000000000000000b2";
/** The name of a project that is archived before the first file. */
const ARCHIVED = "Closed work";
const PAID = "Paid project";
const HEADER = "user,start,duration,description,project";
const ROWS = 3;

interface Row {
  readonly description: string;
  readonly start: number;
}
/** What a run did: the file that waits for its start, and the entries that Clockify must have. */
interface Done {
  files: number;
  waiting: { readonly id: string; readonly rows: readonly Row[] } | undefined;
  last: readonly Row[];
  readonly wanted: Map<string, number>;
  /** The billable project of one row in each file. The row has no value for billable. */
  paid: string;
  /** The entries that are there before the first file. */
  others: ReadonlySet<string>;
  /** What the add-on sent to make an entry. */
  readonly sent: Record<string, unknown>[];
}
const runs = new WeakMap<object, Done>();
function done(world: InvariantWorld): Done {
  let state = runs.get(world.clock);
  if (!state)
    runs.set(
      world.clock,
      (state = {
        files: 0,
        waiting: undefined,
        last: [],
        wanted: new Map(),
        paid: "",
        others: new Set(),
        sent: [],
      }),
    );
  return state;
}

/** An instant in one form, because Clockify writes it without milliseconds. */
const utc = (instant: number | string) => new Date(instant).toISOString();

/** An instant as the wall clock of the user shows it, worked out here and not by the add-on. */
const local = (instant: number, timeZone: string) =>
  new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    dateStyle: "short",
    timeStyle: "medium",
  }).format(instant);

async function act(world: InvariantWorld, path: string, body: object) {
  const response = await world.action(path, body);
  const reply = (await response.json()) as Record<string, unknown>;
  if (!response.ok)
    throw new Error(
      `${path} answered ${response.status}: ${JSON.stringify(reply)}`,
    );
  return reply;
}

/**
 * Upload rows with times in the zone of the user. The file also has a repeated row, an unknown user and an archived
 * project. The first row can have a corrected length.
 */
async function preview(
  world: InvariantWorld,
  rows: readonly Row[],
  corrected = false,
) {
  const line = (row: Row) =>
    `${EMAIL},${local(row.start, world.setting.timeZone)},${corrected && row === rows[0] ? CORRECTED : DURATION},${row.description},`;
  const reply = await act(world, "/actions/preview", {
    csv: [
      HEADER,
      ...rows.map(line),
      line(rows[0]!),
      "nobody@example.com,2026-01-12 09:00,1:00,Nobody,",
      `${EMAIL},2026-01-12 09:00,1:00,File of closed work,${ARCHIVED}`,
      `${EMAIL},2026-01-12 10:00,1:00,Paid work,${PAID}`,
    ].join("\n"),
  });
  if (reply.status !== "previewed")
    throw new Error(`The preview answered ${JSON.stringify(reply)}.`);
  Object.assign(done(world), {
    waiting: { id: String(reply.importId), rows },
    last: rows,
  });
}

/** A person changes the workspace in Clockify, the owner by default. */
async function inClockify(
  world: InvariantWorld,
  method: string,
  path: string,
  body: object,
  user?: string,
) {
  const response = await world.userFetch(user)(
    new Request(`${world.clock.url}/workspaces/${world.workspaceId}${path}`, {
      method,
      headers: { "x-api-key": "local", "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  if (!response.ok)
    throw new Error(`${method} ${path} returned ${response.status}.`);
  return (await response.json()) as { readonly id: string };
}

/** A person saves an entry with the text of a row. Without an end, it is a running timer. */
async function saveEntry(
  world: InvariantWorld,
  user: string | undefined,
  { description, start }: Row,
  end?: number,
) {
  const entry = {
    start: utc(start),
    ...(end && { end: utc(end) }),
    description,
  };
  await inClockify(world, "POST", "/time-entries", entry, user);
}

/** Rows of a new file, 45 seconds after noon UTC of days on which no clock changes near that time. */
function rowsOf(world: InvariantWorld): Row[] {
  const file = done(world).files++;
  const first = Date.UTC(2026, 0, 12, 12, 0, 45) + file * ROWS * DAY;
  return Array.from({ length: ROWS }, (_, index) => ({
    description: `File ${file} row ${index}`,
    start: first + index * DAY,
  }));
}

async function start(world: InvariantWorld) {
  const { waiting, wanted } = done(world);
  if (!waiting) return;
  const reply = await act(world, "/actions/start", {
    importId: waiting.id,
  });
  if (reply.status !== "started")
    throw new Error(`Start answered ${JSON.stringify(reply)}.`);
  await world.finished(waiting.id);
  const page = await world.clock.sendComponent("/components/import");
  if (!(await page.text()).includes("The import is complete."))
    throw new Error("The page does not say that the import is complete.");
  for (const { description, start } of waiting.rows)
    wanted.set(description, start);
  done(world).waiting = undefined;
}

/** Clockify stores a row, and its answer does not reach the add-on. */
async function startWithLostAnswer(world: InvariantWorld) {
  if (!done(world).waiting) await preview(world, rowsOf(world));
  world.clock.inject({
    kind: "after-write",
    status: 502,
    remaining: 1,
    operation: "timeEntries.createForUser",
  });
  await start(world);
}

export const invariants = defineInvariants({
  // An import waits for Clockify's list between two runs, so a run takes seconds.
  runs: 3,
  length: 3,
  // These entries are not the rows of the file: the same work of another person, a timer that still runs, and an entry
  // that starts at the instant at which the add-on no longer looks for the last row.
  async setup(world) {
    const rows = rowsOf(world);
    const [first, , last] = rows as [Row, Row, Row];
    await saveEntry(world, OTHER_MEMBER, first, first.start + LENGTH);
    await saveEntry(world, undefined, first);
    const start = last.start + policy.addon.csvWindow;
    await saveEntry(world, undefined, { ...last, start }, start + HOUR);
    done(world).others = new Set(world.clock.state.entries.map(({ id }) => id));
    const project = { name: ARCHIVED };
    const { id } = await inClockify(world, "POST", "/projects", project);
    await inClockify(world, "PUT", `/projects/${id}`, {
      ...project,
      archived: true,
    });
    const paid = { name: PAID, billable: true };
    done(world).paid = (await inClockify(world, "POST", "/projects", paid)).id;
    await preview(world, rows);
  },
  /** Keep what the add-on sends to make an entry. */
  async transport(request, next, world) {
    if (request.method !== "POST" || !request.url.endsWith("/time-entries"))
      return next(request);
    const body = await request.text();
    done(world).sent.push(JSON.parse(body));
    return next(new Request(request, { body }));
  },
  // The add-on looks for a lost entry for some seconds, so one run is enough.
  settle: (world) => (world.seed === 1 ? startWithLostAnswer : start)(world),
  invariants: [
    {
      name: "each row of a started import is in Clockify exactly once",
      description:
        "Before the admin presses Start, a file changes nothing. After it, each valid row has one entry at its time in the zone of its user, also when a person added the entry first, when the file is imported again, also with a corrected length, or when Clockify's answer is lost.",
      check(world) {
        const saved = world.clock.state.entries
          .filter(
            ({ id, description }) =>
              !done(world).others.has(id) &&
              /^(?:File|Nobody)/.test(description ?? ""),
          )
          .map(
            ({ description, timeInterval }) =>
              `${description} from ${utc(timeInterval.start)} to ${utc(timeInterval.end!)}`,
          )
          .sort()
          .join("; ");
        world.compared(done(world).wanted.size, "a row of a started import");
        const wanted = [...done(world).wanted]
          .map(
            ([description, start]) =>
              `${description} from ${utc(start)} to ${utc(start + LENGTH)}`,
          )
          .sort()
          .join("; ");
        if (saved !== wanted)
          return `Clockify has [${saved}], the files have [${wanted}].`;
      },
    },
    {
      name: "a request has only what the file has",
      description:
        "One valid row of the file names a project, and none names a task or a tag. The requests and the rows of the preview agree.",
      async check(world) {
        const saved = await world.db.run({
          sql: "SELECT mapping FROM csv_import_rows WHERE mapping IS NOT NULL",
          params: [],
        });
        const rows: object[] = [
          ...done(world).sent,
          ...saved.map(({ mapping }) => JSON.parse(String(mapping))),
        ];
        const others = rows.filter(
          (row) => !JSON.stringify(row).includes(done(world).paid),
        );
        world.compared(others.length, "a request or a row of the preview");
        for (const row of others)
          for (const field of Object.keys(row))
            if (/project|task|tag/.test(field))
              return `The field ${field} is in ${JSON.stringify(row)}.`;
      },
    },
    {
      name: "a row without a value for billable is billable when its project is",
      description:
        "Clockify makes an entry without this field not billable, also on a billable project. The preview shows the value of each row before the start.",
      async check(world) {
        const page = await world.clock.sendComponent("/components/import");
        const row = (await page.text())
          .split("<tr")
          .find((text) => text.includes(`>${PAID}<`));
        world.compared(1, "a row on a billable project");
        if (!row?.includes(">yes<"))
          return "The preview does not say that the row on a billable project is billable.";
        const wrong = world.clock.state.entries.find(
          ({ projectId, billable }) =>
            projectId === done(world).paid && !billable,
        );
        if (wrong)
          return `The entry "${wrong.description}" on a billable project is not billable.`;
      },
    },
    {
      name: "the preview says what is wrong with a row",
      async check(world) {
        const page = await world.clock.sendComponent("/components/import");
        const text = await page.text();
        world.compared(1, "a file with wrong rows");
        if (!text.includes("No user has this email or name."))
          return "The page does not say that a user is unknown.";
        if (!text.includes("No active project has this name."))
          return "The page does not say that a project is archived.";
        if (!text.includes("This row repeats row 2."))
          return "The page does not say that a row is there twice.";
      },
    },
  ],
  steps: [
    { name: "an admin starts the import", weight: 2, run: start },
    {
      name: "an admin uploads a file",
      async run(world) {
        const { last, wanted } = done(world);
        const again = world.random.chance(0.5);
        const corrected = again && wanted.has(last[0]!.description);
        await preview(world, again ? last : rowsOf(world), corrected);
        if (again)
          world.note(
            corrected
              ? "the imported file with a corrected length"
              : "the same file as before",
          );
      },
    },
    {
      name: "a person adds an entry of the file before the start",
      weight: 2,
      async run(world) {
        const { waiting, wanted } = done(world);
        const row = waiting?.rows[1];
        if (!row || wanted.has(row.description)) return;
        await saveEntry(world, undefined, row, row.start + LENGTH);
        wanted.set(row.description, row.start);
      },
    },
  ],
});
