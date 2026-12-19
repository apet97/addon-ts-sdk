import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkInvariants,
  formatInvariantReport,
} from "@apet97/clockify-addon-sdk/testing";
import { addon } from "../src/generated/addon.js";
import { payrollInvariants } from "./invariants.js";
import { payrollSink } from "./lab.js";

test("the payroll invariants hold across seeded runs with people, faults, lost deliveries and restarts", async () => {
  const sink = await payrollSink();
  try {
    const report = await checkInvariants({
      addon,
      ...payrollInvariants(sink),
      runs: 12,
    });
    assert.ok(report.ok, formatInvariantReport(report));
    assert.ok(report.checks > 400, `Only ${report.checks} checks ran.`);
  } finally {
    await sink.close();
  }
});
