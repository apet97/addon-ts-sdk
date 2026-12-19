import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkInvariants,
  formatInvariantReport,
} from "@apet97/clockify-addon-sdk/testing";
import { addon } from "../src/generated/addon.js";
import { ledgerInvariants } from "./invariants.js";

test("the ledger's invariants hold across seeded runs with faults, an upgrade with data, and removal", async () => {
  const report = await checkInvariants({
    addon,
    ...ledgerInvariants,
    runs: 12,
  });
  assert.ok(report.ok, formatInvariantReport(report));
  assert.ok(report.checks > 100, `Only ${report.checks} checks ran.`);
});
