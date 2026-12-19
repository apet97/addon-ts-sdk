import assert from "node:assert/strict";
import { test } from "node:test";
import { addon } from "../src/generated/addon.js";
import { checkFeedInvariants, formatReport } from "./invariants.js";

test("the feeds' invariants hold across seeded runs with faults, access changes and removal", async () => {
  const report = await checkFeedInvariants(addon, { runs: 12 });
  assert.ok(report.ok, formatReport(report));
  assert.equal(report.checks, report.runs * 5);
});
