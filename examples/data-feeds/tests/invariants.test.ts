import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkInvariants,
  formatInvariantReport,
} from "@apet97/clockify-addon-sdk/testing";
import { addon } from "../src/generated/addon.js";
import { feedInvariants } from "./invariants.js";

test("the feeds' invariants hold across seeded runs with access changes, report rewrites and removal", async () => {
  const runs = 30;
  const report = await checkInvariants({ addon, ...feedInvariants, runs });
  assert.ok(report.ok, formatInvariantReport(report));
  assert.ok(report.checks > runs * 6 * 4, `Only ${report.checks} checks ran.`);
});

test("a feed whose filters match no entry serves no numbers and matches the empty direct report", async () => {
  // Seed 13 filters to a client and a project of the other client, so every report is empty.
  const report = await checkInvariants({
    addon,
    ...feedInvariants,
    runs: 1,
    seed: 13,
  });
  assert.ok(report.ok, formatInvariantReport(report));
});
