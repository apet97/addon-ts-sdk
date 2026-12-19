import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkInvariants,
  formatInvariantReport,
} from "@apet97/clockify-addon-sdk/testing";
import { addon } from "../src/generated/addon.js";
import { migrationInvariants } from "./invariants.js";

test("the migration invariants hold across seeded runs of CSV and Harvest imports with create faults and crashes", async () => {
  const report = await checkInvariants({
    addon,
    ...migrationInvariants,
    runs: 8,
  });
  assert.ok(report.ok, formatInvariantReport(report));
  assert.ok(report.checks > 8 * 3 * 3, `Only ${report.checks} checks ran.`);
});
