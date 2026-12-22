import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkInvariants,
  formatInvariantReport,
} from "@apet97/clockify-addon-sdk/testing";
import { addon } from "../src/generated/addon.js";
import { ledgerInvariants, ledgerUpgrade } from "./invariants.js";

test("the projection and the page equal Clockify after changes, faults and an upgrade of the last release with data", async () => {
  const report = await checkInvariants({
    addon,
    ...ledgerInvariants,
    upgrade: ledgerUpgrade(3),
    runs: 30,
  });
  assert.ok(report.ok, formatInvariantReport(report));
  assert.ok(report.checks > 100, `Only ${report.checks} checks ran.`);
});

test("an upgrade of the first release keeps every stored entry", async () => {
  const report = await checkInvariants({
    addon,
    ...ledgerInvariants,
    upgrade: ledgerUpgrade(1),
    runs: 1,
  });
  assert.ok(report.ok, formatInvariantReport(report));
});
