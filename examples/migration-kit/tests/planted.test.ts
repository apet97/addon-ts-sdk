import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkInvariants,
  formatInvariantReport,
  INVARIANT_JOB_PROGRESS,
} from "@apet97/clockify-addon-sdk/testing";
import { plantedAddon, type Addon } from "./lab.js";
import { INVARIANTS, migrationInvariants } from "./invariants.js";

async function broke(addon: Addon, invariant: string) {
  const report = await checkInvariants({
    addon,
    ...migrationInvariants,
    runs: 8,
  });
  assert.equal(report.ok, false, "The planted bug went unnoticed.");
  assert.equal(
    report.failures[0]?.invariant,
    invariant,
    formatInvariantReport(report),
  );
}

test("planted bug: an uncertain send treated as absent without a read-back writes a row twice after a crash", async () => {
  await using planted = await plantedAddon(
    "lib/engine.ts",
    "readBack: (stored, prior) =>\n          settle(prior.reason, () => search(markerOf(stored))),",
    'readBack: () => ({ status: "absent", confirmed: true }),',
  );
  await broke(planted.addon, INVARIANTS.once);
});

test("planted bug: a lost answer treated as not sent writes a row twice under faults", async () => {
  await using planted = await plantedAddon(
    "lib/engine.ts",
    'if (outcome.status === "refused")\n    return {\n      status: "refused",\n      reason: outcome.reason.kind === "rate-limited" ? RATE_LIMITED : NOT_SENT,\n      error: outcome.error,\n    };',
    'return { status: "refused", reason: NOT_SENT };',
  );
  await broke(planted.addon, INVARIANTS.once);
});

test("planted bug: a CSV adapter that ends every entry 15 minutes early breaks the source invariant", async () => {
  await using planted = await plantedAddon(
    "lib/adapters/csv.ts",
    "end: iso(end),",
    "end: iso(end - 15 * 60_000),",
  );
  await broke(planted.addon, INVARIANTS.source);
});

test("planted bug: a final check that counts a minute more per row on both sides breaks the totals invariant", async () => {
  await using planted = await plantedAddon(
    "lib/source.ts",
    "  return Math.round((Date.parse(entry.end) - Date.parse(entry.start)) / 1_000);",
    "  return Math.round((Date.parse(entry.end) - Date.parse(entry.start)) / 1_000) + 60;",
  );
  await broke(planted.addon, INVARIANTS.totals);
});

test("planted bug: a project the import creates as private breaks the source invariant", async () => {
  await using planted = await plantedAddon(
    "lib/clockify.ts",
    "{ name, isPublic: true }",
    "{ name, isPublic: false }",
  );
  await broke(planted.addon, INVARIANTS.source);
});

test("planted bug: a read that ignores the admin's time zone breaks the source invariant", async () => {
  await using planted = await plantedAddon(
    "handlers/actions.read.ts",
    'const timeZone = text(body.timeZone) || "UTC";',
    'const timeZone = "UTC";',
  );
  await broke(planted.addon, INVARIANTS.source);
});

test("planted bug: Harvest days that start at 09:00 UTC in any zone break the source invariant", async () => {
  await using planted = await plantedAddon(
    "lib/adapters/harvest.ts",
    "wallClock(row.spent_date, DAY_START_MINUTES, timeZone);",
    'wallClock(row.spent_date, DAY_START_MINUTES, "UTC");',
  );
  await broke(planted.addon, INVARIANTS.source);
});

test("planted bug: an import that leaves the member's rate as it is breaks the source invariant", async () => {
  await using planted = await plantedAddon(
    "lib/engine.ts",
    "segment.billableCents > 0 ? segment.billableCents : null,",
    "null,",
  );
  await broke(planted.addon, INVARIANTS.source);
});

test("planted bug: a page that asks for the progress under the migration's ID breaks the kit's progress rule", async () => {
  await using planted = await plantedAddon(
    "handlers/components.migrate.ts",
    "ctx.jobs.progress(importSubject(migration))",
    "ctx.jobs.progress(migration.id)",
  );
  await broke(planted.addon, INVARIANT_JOB_PROGRESS);
});
