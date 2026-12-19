import assert from "node:assert/strict";
import type { EmulatorFault } from "@apet97/clockify115-testkit/emulator";
import {
  csvRows,
  entriesNamed,
  harvestAccount,
  lab,
  LEASE_MS,
  type Addon,
  type Lab,
} from "./lab.js";

/** The business invariants of the migration kit, as checks that return what broke. */

export function isEntryCreate(request: Request): boolean {
  return (
    request.method === "POST" &&
    /\/user\/[^/]+\/time-entries$/.test(new URL(request.url).pathname)
  );
}

/** Source rows with more than one destination entry. */
export function duplicates(run: Lab, names: readonly string[]): string[] {
  return names.filter((name) => entriesNamed(run.clock, name).length > 1);
}

/** Source rows with no destination entry. */
export function absent(run: Lab, names: readonly string[]): string[] {
  return names.filter((name) => entriesNamed(run.clock, name).length === 0);
}

/** A deterministic generator for fault schedules. */
export function random(seed: number) {
  let state = Math.imul(seed + 1, 2_654_435_761) >>> 0 || 1;
  const next = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4_294_967_296;
  };
  for (let warm = 0; warm < 4; warm++) next();
  return next;
}

const FAULTS: readonly ((remaining: number) => EmulatorFault)[] = [
  (remaining) => ({
    kind: "disconnect-after-write",
    operation: "timeEntries.createForUser",
    remaining,
  }),
  (remaining) => ({
    kind: "after-write",
    status: 502,
    operation: "timeEntries.createForUser",
    remaining,
  }),
  (remaining) => ({
    kind: "before-write",
    status: 503,
    operation: "timeEntries.createForUser",
    remaining,
  }),
  (remaining) => ({
    kind: "clockify-429",
    retryAfter: 1,
    operation: "timeEntries.createForUser",
    remaining,
  }),
];

export function faultSchedule(seed: number): EmulatorFault[] {
  const next = random(seed);
  return Array.from({ length: 1 + Math.floor(next() * 3) }, () =>
    FAULTS[Math.floor(next() * FAULTS.length)]!(1 + Math.floor(next() * 2)),
  );
}

/** Import until the migration is imported, continuing after each stop as an admin would. */
export async function importUntilDone(run: Lab, read: object, rounds = 4) {
  let migration = await run.importAll(read);
  for (
    let round = 1;
    round < rounds && migration.status === "stopped";
    round++
  ) {
    const preview = await run.post("/actions/preview");
    const started = await run.post("/actions/start", {
      digest: preview.digest,
    });
    assert.equal(started.status, "started", JSON.stringify(started));
    migration = await run.settled(String(started.subjectId));
  }
  return migration;
}

/** Invariant 1 under faults: one source row never creates two destination entries, for either adapter. */
export async function faultInvariant(
  seed: number,
  source: "csv" | "harvest",
  addon?: Addon,
) {
  const harvest = harvestAccount(8, `Seed ${seed}`);
  const csv = csvRows(8, `Seed ${seed}`);
  await using run = await lab({
    ...(addon && { addon }),
    ...(source === "harvest" && { harvest }),
    emulator: { faults: faultSchedule(seed) },
  });
  const names = source === "harvest" ? harvest.names : csv.names;
  const migration = await importUntilDone(
    run,
    source === "harvest"
      ? { token: "harvest-token", accountId: "42" }
      : { csv: csv.csv },
  );
  return {
    status: migration.status,
    duplicates: duplicates(run, names),
    absent: absent(run, names),
  };
}

/**
 * Invariant 2: the process dies after Clockify took a create and before the add-on recorded it. A new process resumes
 * the import from the receipts and finishes without a duplicate.
 */
export async function crashInvariant(addon?: Addon, crashAt = 3) {
  const { csv, names } = csvRows(8, "Crash");
  let creates = 0;
  await using run = await lab({
    ...(addon && { addon }),
    transport: (clock) => async (input, init) => {
      const request = new Request(input, init);
      if (isEntryCreate(request) && ++creates === crashAt) {
        await clock.fetch(request);
        return new Promise<Response>(() => undefined);
      }
      return clock.fetch(request);
    },
  });
  const read = await run.post("/actions/read", { csv });
  assert.equal(read.status, "read");
  const preview = await run.post("/actions/preview");
  const started = await run.post("/actions/start", { digest: preview.digest });
  assert.equal(started.status, "started");
  for (let wait = 0; wait < 400 && creates < crashAt; wait++)
    await new Promise((r) => setTimeout(r, 5));
  assert.equal(creates, crashAt, "The first process reached the crash.");
  await run.server.close();
  const next = await run.boot();
  await run.clock.advance(LEASE_MS * 2);
  const resumed = (await next.addon.runSchedules()).at(0);
  assert.ok(
    resumed?.status === "started",
    "The hourly resume job starts the import again.",
  );
  await resumed.completion;
  const migration = await run.settled(String(started.subjectId));
  return {
    status: migration.status,
    duplicates: duplicates(run, names),
    absent: absent(run, names),
  };
}

/** Invariant 3: after an import, the final check's expected and actual totals match and it passes. */
export async function reconciliationInvariant(seed: number) {
  const { csv, names } = csvRows(6, `Totals ${seed}`);
  await using run = await lab({ emulator: { faults: faultSchedule(seed) } });
  await importUntilDone(run, { csv });
  const checked = await run.check();
  return { report: checked.report, absent: absent(run, names) };
}
