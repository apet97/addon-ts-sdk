import {
  defineInvariants,
  timeEntryFaults,
  timeEntrySteps,
  type CheckInvariantsOptions,
  type InvariantWorld,
} from "@apet97/clockify-addon-sdk/testing";
import { firstRow, sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { tokenCodec } from "../src/generated/codec.js";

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

/** The sidebar's count and hours equal the finished entries that Clockify holds at or above the minimum. */
async function pageDifference(
  world: InvariantWorld,
): Promise<string | undefined> {
  const minimum = await minimumSeconds(world);
  const counted = twinEntries(world).filter(
    (entry) => secondsOf(entry) >= minimum,
  );
  const seconds = counted.reduce((sum, entry) => sum + secondsOf(entry), 0);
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
  ],
  steps: [
    ...timeEntrySteps,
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
        const value = world.random.pick([0, 0, 5, 30])!;
        const response = await world.clock.sendLifecycle("SETTINGS_UPDATED", {
          settings: [{ id: "minimumMinutes", name: "Minimum", value }],
        });
        if (!response.ok)
          throw new Error(`SETTINGS_UPDATED returned ${response.status}.`);
        world.note(`minimum ${value} min`);
      },
    },
  ],
  faults: timeEntryFaults,
});

/** Release 2 with its own ledger, upgraded to the projection. */
export const ledgerUpgrade: NonNullable<CheckInvariantsOptions["upgrade"]> = {
  from: 2,
  async before(world) {
    // Release 2 kept its own ledger. Store what its webhooks would have stored.
    const entries = twinEntries(world);
    await world.db.atomic(
      entries.map((entry) => {
        const seconds = secondsOf(entry);
        return sql(
          "INSERT INTO ledger_entries (workspace_id, entry_id, user_id, seconds, minutes) VALUES (?, ?, ?, ?, ?)",
          [
            world.workspaceId,
            entry.id,
            entry.userId,
            seconds,
            Math.ceil(seconds / 60),
          ],
        );
      }),
    );
    if (!entries.length) throw new Error("Release 2 stored no entry.");
    world.note(`release 2 stored ${entries.length} entries`);
  },
  invariants: [
    {
      name: "an upgrade keeps every stored entry",
      description:
        "The page shows the same entries and hours right after the upgrade, before the first reconcile.",
      check: pageDifference,
    },
  ],
};
