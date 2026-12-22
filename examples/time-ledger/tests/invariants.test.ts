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
    runs: 30,
  });
  assert.ok(report.ok, formatInvariantReport(report));
  assert.ok(report.checks > 100, `Only ${report.checks} checks ran.`);
});

// Six 429s in a row outlast the job's own repeats, so the 429 reaches the add-on's code. The twin's 429s hit only the
// add-on's requests, never the steps' own.
test("the ledger's invariants hold when a rate limit outlasts the job's repeats", async () => {
  const report = await checkInvariants({
    addon,
    ...ledgerInvariants,
    faults: [
      {
        kind: "clockify-429",
        operation: "timeEntries.listForUser",
        retryAfter: 0,
        remaining: 6,
      },
    ],
    faultRate: 0.15,
    runs: 12,
  });
  assert.ok(report.ok, formatInvariantReport(report));
});
