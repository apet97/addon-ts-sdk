import assert from "node:assert/strict";
import { test } from "node:test";
import {
  crashInvariant,
  faultInvariant,
  reconciliationInvariant,
} from "./invariants.js";

const SEEDS = [1, 2, 3, 4, 5, 6];

for (const source of ["csv", "harvest"] as const)
  test(`${source}: one source entry never creates two destination entries, under ${SEEDS.length} fault schedules`, async () => {
    for (const seed of SEEDS) {
      const result = await faultInvariant(seed, source);
      assert.deepEqual(
        result,
        { status: "imported", duplicates: [], absent: [] },
        `seed ${seed}`,
      );
    }
  });

test("resume after a crash completes without duplicates", async () => {
  assert.deepEqual(await crashInvariant(), {
    status: "imported",
    duplicates: [],
    absent: [],
  });
});

test("reconciliation totals match after imports under faults", async () => {
  for (const seed of SEEDS.slice(0, 3)) {
    const { report, absent } = await reconciliationInvariant(seed);
    assert.deepEqual(absent, []);
    assert.equal(report?.status, "passed", JSON.stringify(report));
    assert.deepEqual(report.expected, report.actual);
  }
});
