/**
 * What an import must be right about, checked with checkInvariants of @apet97/clockify-addon-sdk/testing against the
 * Clockify twin. An admin previews files, previews one file again, starts and cancels imports, and the add-on's
 * process dies in the middle of one. Clockify must never hold a row twice, each entry must start at the time that the
 * file says in the zone of its user, and the page must agree with Clockify.
 */
import {
  defineInvariants,
  type InvariantWorld,
} from "@apet97/clockify-addon-sdk/testing";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { setTimeout as delay } from "node:timers/promises";
import { LEASE_MS } from "./lab.js";

const DAY = 86_400_000;
const POLLS = 2_000;
const POLL_MS = 5;
/** Virtual time for each poll. The import waits minutes on its clock before it reads an uncertain entry back. */
const PUMP_MS = 500;
const PROJECT = "00000000000000000000a001";

interface TwinUser {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly settings?: { readonly timeZone?: string };
}
interface TwinEntry {
  readonly id: string;
  readonly userId: string;
  readonly projectId?: string | null;
  readonly description?: string | null;
  readonly timeInterval: {
    readonly start: string;
    readonly end?: string | null;
  };
}
interface Row {
  readonly user: TwinUser;
  readonly project: boolean;
  /** The zone of the user when the admin previewed the file. */
  readonly zone: string;
  /** As the file writes it: local time in the zone of the user. */
  readonly start: string;
  readonly minutes: number;
}

/** Each row that a file of this run had, by its description, and the last file. */
interface Run {
  readonly rows: Map<string, Row>;
  file: string;
}
const runs = new WeakMap<object, Run>();
function runOf(world: InvariantWorld): Run {
  const known = runs.get(world.clock);
  if (known) return known;
  const made: Run = { rows: new Map(), file: "" };
  runs.set(world.clock, made);
  return made;
}

const entriesOf = (world: InvariantWorld) =>
  world.clock.state.entries as readonly TwinEntry[];
const usersOf = (world: InvariantWorld) =>
  world.clock.state.users as readonly TwinUser[];

async function act(world: InvariantWorld, path: string, body: object = {}) {
  const response = await world.action(path, body);
  const reply = await response.text();
  world.note(`${path}: ${response.status} ${reply.slice(0, 200)}`);
  if (response.status !== 200)
    throw new Error(`${path} returned ${response.status}: ${reply}`);
  return JSON.parse(reply) as { status: string; importId?: string };
}

/** Press a button of the newest import that is open, as the page shows it. */
async function press(world: InvariantWorld, path: string) {
  const [open] = await world.db.run(
    sql(
      "SELECT import_id FROM csv_imports WHERE workspace_id = ? AND addon_id = ? AND status IN ('previewed', 'importing', 'failed') ORDER BY created_at DESC, import_id DESC LIMIT 1",
      [world.workspaceId, world.addonId],
    ),
  );
  if (!open) return { status: "nothing", importId: undefined };
  return act(world, path, { importId: String(open.import_id) });
}

/** Let time pass, for Clockify and the add-on, until the import job has ended. */
async function ended(world: InvariantWorld, importId: string) {
  const jobs = world.app.jobs.forInstallation(world, () =>
    Promise.reject(new Error("A status read needs no client.")),
  );
  for (let poll = 0; poll < POLLS; poll++) {
    if ((await jobs.status(importId))?.status === "unowned") return;
    await world.advance(PUMP_MS);
    await delay(POLL_MS);
  }
  throw new Error("The import job does not end.");
}

const zoneOf = (user: TwinUser) => user.settings?.timeZone ?? "UTC";

function file(world: InvariantWorld) {
  const { random } = world;
  const { rows } = runOf(world);
  const lines = ["user,project,description,start,duration"];
  for (let count = 1 + random.int(5); count > 0; count--) {
    const user = random.pick(usersOf(world))!;
    const project = random.chance(0.5);
    const day = new Date(world.now() - (2 + random.int(20)) * DAY)
      .toISOString()
      .slice(0, 10);
    // A row number in the minutes, so no two rows of a run have one user and one start.
    const at = 8 * 60 + rows.size;
    const start = `${day} ${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}`;
    const minutes = 15 * (1 + random.int(12));
    const description = `Row ${rows.size}`;
    rows.set(description, {
      user,
      project,
      zone: zoneOf(user),
      start,
      minutes,
    });
    lines.push(
      [
        random.chance(0.5) ? user.email : user.name,
        project ? "Site" : "",
        description,
        start,
        (minutes / 60).toFixed(2),
      ].join(),
    );
  }
  if (random.chance(0.3)) lines.push(`Nobody,,No such user,2026-12-01 09:00,1`);
  return lines.join("\n");
}

/** An instant as the file would write it in this zone. */
const local = (instant: string, timeZone: string) =>
  new Date(instant).toLocaleString("sv-SE", { timeZone }).slice(0, 16);

export const importInvariants = defineInvariants({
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
  setup(world) {
    // The twin has entries of its own, which no file has.
    const entries = world.clock.state.entries as { id: string }[];
    entries.splice(
      0,
      Infinity,
      ...entries.filter(({ id }) => world.everyday(id)),
    );
  },
  steps: [
    {
      name: "an admin previews a file",
      weight: 3,
      run(world) {
        const run = runOf(world);
        run.file = file(world);
        return act(world, "/actions/preview", { csv: run.file });
      },
    },
    {
      name: "an admin previews the last file again",
      run(world) {
        const { file: csv, rows } = runOf(world);
        // After a move of the user the same file means other instants.
        const moved = [...rows.values()].some(
          ({ user, zone }) => zoneOf(user) !== zone,
        );
        return csv && !moved && act(world, "/actions/preview", { csv });
      },
    },
    {
      name: "an admin starts the import",
      weight: 4,
      async run(world) {
        const { importId } = await press(world, "/actions/start");
        if (importId) await ended(world, importId);
      },
    },
    {
      name: "an admin starts the import and the process dies",
      weight: 2,
      async run(world) {
        await press(world, "/actions/start");
        await delay(world.random.int(20));
        await world.restart({ crash: true, laterMs: LEASE_MS });
      },
    },
    {
      name: "an admin cancels",
      run: (world) => press(world, "/actions/cancel"),
    },
    {
      name: "an hour passes",
      async run(world) {
        world.note(JSON.stringify(await world.runSchedules()));
      },
    },
  ],
  faults: [
    {
      kind: "clockify-429",
      operation: "timeEntries.createForUser",
      retryAfter: 0,
    },
    {
      kind: "after-write",
      status: 502,
      operation: "timeEntries.createForUser",
    },
    { kind: "clockify-429", operation: "users.list", retryAfter: 0 },
    { kind: "server-error", operation: "timeEntries.listForUser" },
  ],
  async settle(world) {
    world.note(JSON.stringify(await world.runSchedules()));
    // The schedule started again an import that a dead process left.
    const open = await world.db.run(
      sql("SELECT import_id FROM csv_imports WHERE status = 'importing'"),
    );
    for (const { import_id } of open) await ended(world, String(import_id));
  },
  invariants: [
    {
      name: "Clockify holds each row at most once, at the time that the file says",
      check(world) {
        const seen = new Set<string>();
        for (const entry of entriesOf(world)) {
          // A person logged it in Clockify.
          if (world.everyday(entry.id)) continue;
          world.compared(1, "an entry that an import created");
          const name = entry.description ?? "";
          const row = runOf(world).rows.get(name);
          if (!row) return `No file has the entry "${name}".`;
          if (seen.has(name)) return `Clockify holds "${name}" twice.`;
          seen.add(name);
          const { start, end } = entry.timeInterval;
          const minutes = (Date.parse(end!) - Date.parse(start)) / 60_000;
          if (
            entry.userId !== row.user.id ||
            local(start, row.zone) !== row.start ||
            minutes !== row.minutes ||
            (entry.projectId ?? null) !== (row.project ? PROJECT : null)
          )
            return `The file says ${JSON.stringify(row)}, but Clockify holds ${JSON.stringify(entry)}.`;
        }
      },
    },
  ],
  settled: [
    {
      name: "the page shows a row as created only if Clockify holds it, and leaves no import running",
      description:
        "An import that does not find the entry of a row may say so only if Clockify does not hold the entry.",
      async check(world) {
        const response = await world.clock.sendComponent("/components/import");
        const html = await response.text();
        if (response.status !== 200)
          return `The page returned ${response.status}: ${html}`;
        if (html.includes("The import runs.")) return "An import still runs.";
        const starts = new Set(
          entriesOf(world).map(
            ({ userId, timeInterval }) =>
              `${usersOf(world).find(({ id }) => id === userId)?.name} ${Date.parse(timeInterval.start)}`,
          ),
        );
        const [, named = ""] =
          /<p>Clockify may have added rows? ([\d, ]+), but/.exec(html) ?? [];
        const notFound = new Set(named.split(", "));
        for (const [, row] of html.matchAll(/<tr>([^]*?)<\/tr>/g)) {
          const cells = [...row!.matchAll(/<t[hd][^>]*>([^<]*)<\/t[hd]>/g)].map(
            ([, cell]) => cell!,
          );
          const [number, shown, user, , , , start] = cells;
          // The add-on looked for the entry of this row and did not find it, so Clockify must not hold it.
          const outcome = notFound.has(number!) ? "waiting" : shown;
          if (outcome !== "created" && outcome !== "waiting") continue;
          world.compared(1, "a row of an import that was sent");
          const held = starts.has(`${user} ${Date.parse(start!)}`);
          if (held !== (outcome === "created"))
            return `The page shows ${cells.join(", ")}, but Clockify ${held ? "holds" : "does not hold"} the entry.`;
        }
      },
    },
  ],
});
