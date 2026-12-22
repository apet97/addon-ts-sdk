import {
  defineInvariants,
  type InvariantWorld,
} from "@apet97/clockify-addon-sdk/testing";
import { firstRow, sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { tokenCodec } from "../src/generated/codec.js";
import { PAGE_SIZE } from "../src/lib/sync.js";

const MINUTE = 60_000;
const SETTLE_ATTEMPTS = 5;

interface TwinEntry {
  readonly id: string;
  readonly userId: string;
  readonly workspaceId: string;
  readonly timeInterval: {
    readonly start: string;
    readonly end?: string | null;
  };
}

const secondsOf = ({ timeInterval: { start, end } }: TwinEntry) =>
  Math.max(0, Math.round((Date.parse(end!) - Date.parse(start)) / 1000));

/** The finished entries that Clockify holds for the workspace. */
function twinEntries(world: InvariantWorld): TwinEntry[] {
  return (world.clock.state.entries as TwinEntry[]).filter(
    (entry) =>
      entry.workspaceId === world.workspaceId && entry.timeInterval.end,
  );
}

/** The entries that the steps may change: not those of the harness. */
const own = (world: InvariantWorld) =>
  twinEntries(world).filter(({ id }) => !world.everyday(id));

function members(world: InvariantWorld): string[] {
  return [...world.people()];
}

async function rows(world: InvariantWorld) {
  return (
    await world.db.run(
      sql(
        "SELECT entry_id, user_id, seconds, minutes FROM ledger_entries WHERE workspace_id = ?",
        [world.workspaceId],
      ),
    )
  ).map((row) => ({
    id: String(row.entry_id),
    userId: String(row.user_id),
    seconds: Number(row.seconds),
    minutes: Number(row.minutes),
  }));
}

async function stored(world: InvariantWorld, column: string) {
  const row = await firstRow(
    world.db,
    sql(`SELECT ${column} AS value FROM ledger_totals WHERE workspace_id = ?`, [
      world.workspaceId,
    ]),
  );
  return Number(row?.value ?? 0);
}

async function minimumSeconds(world: InvariantWorld) {
  const row = await firstRow(
    world.db,
    sql(
      "SELECT minimum_minutes FROM ledger_workspaces WHERE workspace_id = ?",
      [world.workspaceId],
    ),
  );
  return Number(row?.minimum_minutes ?? 0) * 60;
}

async function send(
  world: InvariantWorld,
  userId: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  const response = await world.userFetch(userId)(
    new Request(`${world.clock.url}/workspaces/${world.workspaceId}${path}`, {
      method,
      headers: { "x-api-key": "local", "content-type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    }),
  );
  if (!response.ok)
    throw new Error(`${method} ${path} returned ${response.status}.`);
  return response;
}

/** The twin delivers the matching webhook to the add-on as Clockify does, unless the step loses it. */
async function createEntry(world: InvariantWorld, notify: boolean) {
  if (!notify) world.loseWebhooks();
  const userId = world.random.pick(members(world))!;
  const start = Date.UTC(
    2026,
    0,
    1 + world.random.int(28),
    world.random.int(20),
  );
  // Whole seconds, not whole minutes, so rounding the minutes any way but up is caught.
  const seconds = 1 + world.random.int(240 * 60);
  const response = await send(world, userId, "POST", "/time-entries", {
    start: new Date(start).toISOString(),
    end: new Date(start + seconds * 1000).toISOString(),
    description: "Invariant step",
  });
  const created = (await response.json()) as TwinEntry;
  world.note(`${userId} created ${created.id} (${seconds} s)`);
}

/** Delete a finished entry at random, with or without the webhook that reports it. */
async function deleteEntry(world: InvariantWorld, notify: boolean) {
  const entry = world.random.pick(own(world));
  if (!entry) return;
  if (!notify) world.loseWebhooks();
  await send(world, entry.userId, "DELETE", `/time-entries/${entry.id}`);
  world.note(`deleted ${entry.id}${notify ? "" : " without a webhook"}`);
}

async function reconcileUntilDone(world: InvariantWorld) {
  for (let attempt = 0; attempt < SETTLE_ATTEMPTS; attempt++) {
    const outcomes = await world.runSchedules();
    world.note(`reconcile: ${JSON.stringify(outcomes)}`);
    if (outcomes.every(({ status }) => status === "succeeded")) return;
  }
  throw new Error(
    `The reconcile job did not succeed in ${SETTLE_ATTEMPTS} attempts.`,
  );
}

/**
 * The ledger's business rules, the user actions and deliveries that exercise them,
 * and the twin's faults: rate limits and repeated pages during the jobs' list walks.
 */
export const ledgerInvariants = defineInvariants({
  env: {
    codec: tokenCodec(
      Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
        "base64",
      ),
    ),
  },
  emulator: {
    // More entries than one page, so the jobs' list walks have later pages that a fault can repeat.
    seed: {
      entries: [
        ...Array.from({ length: PAGE_SIZE + 10 }, (_, index) => ({
          id: (0xe0000000 + index).toString(16).padStart(24, "0"),
          description: "Earlier work",
          timeInterval: {
            start: new Date(
              Date.UTC(2025, 11, 1, 9) + index * 3_600_000,
            ).toISOString(),
            end: new Date(
              Date.UTC(2025, 11, 1, 9) +
                index * 3_600_000 +
                (index + 1) * MINUTE,
            ).toISOString(),
          },
        })),
        // A running timer: the ledger counts only finished entries.
        {
          id: "0000000000000000e00000ff",
          description: "Running",
          timeInterval: { start: "2026-01-15T09:00:00Z", end: null },
        },
      ],
    },
  },
  invariants: [
    {
      name: "the total equals the sum of the ledger",
      description:
        "The stored total moves with each change, so it must match the rows it summarises.",
      async check(world) {
        const ledger = await rows(world);
        world.compared(ledger.length, "an entry in the ledger");
        const sum = ledger.reduce((total, row) => total + row.seconds, 0);
        const [seconds, entries] = [
          await stored(world, "seconds"),
          await stored(world, "entries"),
        ];
        if (seconds !== sum || entries !== ledger.length)
          return `The total says ${seconds} s in ${entries} entries, but the ledger holds ${sum} s in ${ledger.length}.`;
      },
    },
    {
      name: "a source entry is counted once",
      async check(world) {
        const ledger = await rows(world);
        world.compared(ledger.length, "an entry in the ledger");
        const ids = new Set(ledger.map(({ id }) => id));
        if (ids.size !== ledger.length)
          return "The ledger holds one source entry more than once.";
      },
    },
    {
      name: "minutes round each entry up",
      async check(world) {
        const ledger = await rows(world);
        world.compared(ledger.length, "an entry in the ledger");
        const wrong = ledger.find(
          (row) => row.minutes !== Math.ceil(row.seconds / 60),
        );
        if (wrong)
          return `Entry ${wrong.id} has ${wrong.minutes} minutes for ${wrong.seconds} s.`;
      },
    },
  ],
  settled: [
    {
      name: "after a reconcile the ledger matches Clockify",
      delivered: true,
      async check(world) {
        const minimum = await minimumSeconds(world);
        const expected = new Map(
          twinEntries(world)
            .filter((entry) => secondsOf(entry) >= minimum)
            .map((entry) => [entry.id, entry]),
        );
        world.compared(
          expected.size,
          "a finished entry at or above the minimum",
        );
        const ledger = await rows(world);
        const extra = ledger.filter(({ id }) => !expected.has(id));
        const wrong = ledger.filter(({ id, userId, seconds }) => {
          const entry = expected.get(id);
          return (
            entry && (secondsOf(entry) !== seconds || entry.userId !== userId)
          );
        });
        const missing = [...expected.keys()].filter(
          (id) => !ledger.some((row) => row.id === id),
        );
        if (extra.length || wrong.length || missing.length)
          return `Ledger differs from Clockify: ${missing.length} missing, ${extra.length} extra, ${wrong.length} with another duration or user.`;
      },
    },
    {
      name: "the page shows Clockify's finished entries and hours",
      delivered: true,
      description:
        "The sidebar's count and hours equal the finished entries Clockify holds at or above the minimum.",
      async check(world) {
        const minimum = await minimumSeconds(world);
        const counted = twinEntries(world).filter(
          (entry) => secondsOf(entry) >= minimum,
        );
        world.compared(
          counted.length,
          "a finished entry at or above the minimum",
        );
        const seconds = counted.reduce(
          (sum, entry) => sum + secondsOf(entry),
          0,
        );
        const want = `${counted.length} finished entries, ${(seconds / 3600).toFixed(2)} hours in total.`;
        const clock = world.clock as unknown as {
          sendComponent(path: string): Promise<Response>;
        };
        const page = await clock.sendComponent("/components/ledger");
        const text = (await page.text())
          .replace(/<[^>]+>/g, " ")
          .replace(/\s+/g, " ");
        if (!text.includes(want))
          return `The page says "${/\d+ finished entries[^.]*\./.exec(text)?.[0] ?? text}", but Clockify has "${want}"`;
      },
    },
  ],
  steps: [
    {
      name: "a user adds an entry",
      weight: 3,
      run: (world) => createEntry(world, true),
    },
    {
      name: "a user adds an entry and the webhook is lost",
      run: (world) => createEntry(world, false),
    },
    {
      name: "a user changes an entry",
      weight: 2,
      async run(world) {
        const entry = world.random.pick(own(world));
        if (!entry) return;
        const start = Date.parse(entry.timeInterval.start);
        const seconds = 1 + world.random.int(240 * 60);
        await send(world, entry.userId, "PUT", `/time-entries/${entry.id}`, {
          start: entry.timeInterval.start,
          end: new Date(start + seconds * 1000).toISOString(),
        });
        world.note(`${entry.id} now ${seconds} s`);
      },
    },
    {
      name: "a user deletes an entry",
      run: (world) => deleteEntry(world, true),
    },
    {
      name: "a user deletes an entry and the webhook is lost",
      run: (world) => deleteEntry(world, false),
    },
    {
      name: "the hourly reconcile runs",
      async run(world) {
        world.note(`reconcile: ${JSON.stringify(await world.runSchedules())}`);
      },
    },
    {
      name: "an admin starts a backfill",
      async run(world) {
        const reply = (await (
          await world.action("/actions/backfill")
        ).json()) as { status?: string; subjectId?: string };
        world.note(`backfill ${reply.status}`);
        if (reply.subjectId)
          world.note(`backfill ended ${await world.finished(reply.subjectId)}`);
      },
    },
    {
      name: "an admin changes the minimum",
      async run(world) {
        const value = world.random.pick([0, 0, 5, 15.5, 30])!;
        const response = await world.clock.sendLifecycle("SETTINGS_UPDATED", {
          settings: [{ id: "minimumMinutes", name: "Minimum", value }],
        });
        if (!response.ok)
          throw new Error(`SETTINGS_UPDATED returned ${response.status}.`);
        world.note(`minimum ${value} min`);
      },
    },
  ],
  settle: reconcileUntilDone,
  faults: [
    {
      kind: "clockify-429",
      operation: "timeEntries.listForUser",
      retryAfter: 0,
    },
    { kind: "proxy-429", operation: "users.list" },
    { kind: "repeat-page", operation: "timeEntries.listForUser" },
    { kind: "partial-page", operation: "users.list" },
    { kind: "webhook-repeat" },
  ],
  upgrade: {
    from: 1,
    async before(world) {
      // Release 1 stored entries without minutes. Store what its webhooks would have stored.
      const entries = twinEntries(world);
      const total = entries.reduce((sum, entry) => sum + secondsOf(entry), 0);
      await world.db.atomic([
        ...entries.map((entry) =>
          sql(
            "INSERT INTO ledger_entries (workspace_id, entry_id, user_id, seconds) VALUES (?, ?, ?, ?)",
            [world.workspaceId, entry.id, entry.userId, secondsOf(entry)],
          ),
        ),
        sql(
          "UPDATE ledger_totals SET seconds = ?, entries = ? WHERE workspace_id = ?",
          [total, entries.length, world.workspaceId],
        ),
      ]);
      world.note(`release 1 stored ${entries.length} entries`);
    },
    invariants: [
      {
        name: "an upgrade keeps every stored entry",
        async check(world) {
          const ledger = new Map(
            (await rows(world)).map((row) => [row.id, row.seconds]),
          );
          world.compared(ledger.size, "an entry of the earlier release");
          const lost = twinEntries(world).filter(
            (entry) => ledger.get(entry.id) !== secondsOf(entry),
          );
          if (lost.length)
            return `The upgrade lost or changed ${lost.length} entries.`;
        },
      },
    ],
  },
});
