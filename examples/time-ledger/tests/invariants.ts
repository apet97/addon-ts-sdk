import {
  defineInvariants,
  timeEntryFaults,
  timeEntrySteps,
  type CheckInvariantsOptions,
  type InvariantWorld,
} from "@apet97/clockify-addon-sdk/testing";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { tokenCodec } from "../src/generated/codec.js";

const HOUR = 3_600_000;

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
  (Date.parse(end!) - Date.parse(start)) / 1000;

/** The finished entries that Clockify holds for the workspace. */
function twinEntries(world: InvariantWorld): TwinEntry[] {
  return (world.clock.state.entries as TwinEntry[]).filter(
    (entry) =>
      entry.workspaceId === world.workspaceId && entry.timeInterval.end,
  );
}

/**
 * The minimums that an admin sets, in minutes, and the length in seconds of the shortest entry that counts. The lengths
 * are written out, because the product of 8.3 and 60 is not 498 in floating point.
 */
const MINIMUMS = [
  { minutes: 0, seconds: 0 },
  { minutes: 0, seconds: 0 },
  { minutes: 5, seconds: 300 },
  { minutes: 8.3, seconds: 498 },
  { minutes: 15.5, seconds: 930 },
  { minutes: 30, seconds: 1800 },
] as const;
/** The minimum that the steps of one run sent last, in seconds. The rules never read it from the add-on's own tables. */
const minimums = new WeakMap<object, (typeof MINIMUMS)[number]>();
const minimumOf = (world: InvariantWorld) =>
  minimums.get(world.clock) ?? MINIMUMS[0];

/** The sidebar's count and hours equal the finished entries that Clockify holds at or above the minimum. */
async function pageDifference(
  world: InvariantWorld,
): Promise<string | undefined> {
  const minimum = minimumOf(world);
  const counted = twinEntries(world).filter(
    (entry) => secondsOf(entry) >= minimum.seconds,
  );
  world.compared(counted.length, "a finished entry at or above the minimum");
  const seconds = counted.reduce((sum, entry) => sum + secondsOf(entry), 0);
  const want = `${counted.length} finished entries${minimum.minutes ? ` of at least ${minimum.minutes} minutes` : ""}, ${(seconds / 3600).toFixed(2)} hours in total.`;
  const clock = world.clock as unknown as {
    sendComponent(path: string): Promise<Response>;
  };
  const page = await clock.sendComponent("/components/ledger");
  const text = (await page.text())
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");
  if (!text.includes(want))
    return `The page says "${/\d+ finished entries[^.]*\./.exec(text)?.[0] ?? text}", but Clockify has "${want}"`;
}

/**
 * The ledger's business rules, and the steps and faults that exercise them. checkInvariants adds the rule that the
 * projection equals Clockify's entries.
 */
export const ledgerInvariants = defineInvariants({
  env: {
    codec: tokenCodec(
      Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
        "base64",
      ),
    ),
  },
  invariants: [],
  settled: [
    {
      name: "the page shows Clockify's finished entries and hours",
      description:
        "The sidebar's count and hours equal the finished entries Clockify holds at or above the minimum.",
      check: pageDifference,
    },
    {
      name: "a deleted entry leaves the page at once",
      description:
        "The projection's table keeps a deleted entry, marked as gone, until its next hourly run. The page leaves it out.",
      async check(world) {
        // An entry of the steps: the harness has one of a person who left, who sends no request.
        const entry = twinEntries(world)
          .filter(({ id }) => !world.everyday(id))
          .at(-1);
        if (!entry) return;
        const { clock, workspaceId } = world;
        const response = await world.userFetch(entry.userId)(
          new Request(
            `${clock.url}/workspaces/${workspaceId}/time-entries/${entry.id}`,
            { method: "DELETE", headers: { "x-api-key": "local" } },
          ),
        );
        if (!response.ok)
          throw new Error(`DELETE /time-entries returned ${response.status}.`);
        return pageDifference(world);
      },
    },
  ],
  steps: [
    ...timeEntrySteps,
    {
      name: "a user logs an entry as long as the minimum, or a second shorter",
      weight: 2,
      async run(world) {
        const minimum = minimumOf(world).seconds;
        if (!minimum) return;
        const { clock, workspaceId } = world;
        // Clockify keeps the start and the end of an entry in whole seconds.
        const now = Math.floor(clock.now() / 1000) * 1000;
        const start = now - (5 + world.random.int(48)) * HOUR;
        const seconds = minimum - world.random.int(2);
        const response = await world.userFetch(clock.userId)(
          new Request(`${clock.url}/workspaces/${workspaceId}/time-entries`, {
            method: "POST",
            headers: {
              "x-api-key": "local",
              "content-type": "application/json",
            },
            body: JSON.stringify({
              start: new Date(start).toISOString(),
              end: new Date(start + seconds * 1000).toISOString(),
              description: "As long as the minimum",
            }),
          }),
        );
        if (!response.ok)
          throw new Error(`POST /time-entries returned ${response.status}.`);
        world.note(`logged an entry of ${seconds} s`);
      },
    },
    {
      name: "an admin starts a reconcile",
      async run(world) {
        const reply = (await (
          await world.action("/actions/backfill")
        ).json()) as { status?: string; subjectId?: string };
        world.note(`reconcile ${reply.status}`);
        if (reply.subjectId)
          world.note(
            `reconcile ended ${await world.finished(reply.subjectId)}`,
          );
      },
    },
    {
      name: "an admin changes the minimum",
      async run(world) {
        const minimum = world.random.pick(MINIMUMS)!;
        const value = minimum.minutes;
        const response = await world.clock.sendLifecycle("SETTINGS_UPDATED", {
          settings: [{ id: "minimumMinutes", name: "Minimum", value }],
        });
        if (!response.ok)
          throw new Error(`SETTINGS_UPDATED returned ${response.status}.`);
        minimums.set(world.clock, minimum);
        world.note(`minimum ${value} min`);
      },
    },
  ],
  faults: timeEntryFaults,
});

/** The first release or the last one that kept a ledger of its own, by its last migration, upgraded to the projection. */
export const ledgerUpgrade = (
  from: 1 | 3,
): NonNullable<CheckInvariantsOptions["upgrade"]> => ({
  from,
  async before(world) {
    // Store what the webhooks and the backfill of that release would have stored.
    const entries = twinEntries(world);
    if (!entries.length) throw new Error(`Release ${from} stored no entry.`);
    const { workspaceId } = world;
    await world.db.atomic([
      ...entries.map((entry) =>
        sql(
          "INSERT INTO ledger_entries (workspace_id, entry_id, user_id, seconds) VALUES (?, ?, ?, ?)",
          [workspaceId, entry.id, entry.userId, secondsOf(entry)],
        ),
      ),
      sql(
        "INSERT INTO ledger_totals (workspace_id, seconds, entries) VALUES (?, ?, ?)",
        [
          workspaceId,
          entries.reduce((sum, entry) => sum + secondsOf(entry), 0),
          entries.length,
        ],
      ),
      // Both releases stored the workspace name.
      sql(
        "UPDATE ledger_workspaces SET name = 'Office' WHERE workspace_id = ?",
        [workspaceId],
      ),
      ...(from === 3
        ? [
            sql("UPDATE ledger_entries SET minutes = (seconds + 59) / 60"),
            sql(
              "INSERT INTO ledger_backfilled (workspace_id, user_id) VALUES (?, ?)",
              [workspaceId, world.clock.userId],
            ),
          ]
        : []),
    ]);
    world.note(`release ${from} stored ${entries.length} entries`);
  },
  invariants: [
    {
      name: "an upgrade keeps every stored entry",
      description:
        "The page shows the same entries and hours right after the upgrade, before the first reconcile.",
      check: pageDifference,
    },
  ],
});
