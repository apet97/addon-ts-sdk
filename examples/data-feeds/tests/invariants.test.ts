import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkInvariants,
  formatInvariantReport,
} from "@apet97/clockify-addon-sdk/testing";
import { addon } from "../src/generated/addon.js";
import { feedInvariants } from "./invariants.js";

test("the feeds' invariants hold across seeded runs with access changes, report rewrites and removal", async () => {
  const report = await checkInvariants({ addon, ...feedInvariants, runs: 12 });
  assert.ok(report.ok, formatInvariantReport(report));
  assert.ok(report.checks > 12 * 6 * 4, `Only ${report.checks} checks ran.`);
});
