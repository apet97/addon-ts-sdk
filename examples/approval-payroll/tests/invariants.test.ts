import assert from "node:assert/strict";
import { test } from "node:test";
import { payrollInvariants } from "./invariants.js";
import { checkInvariants, formatReport } from "./property.js";

test("the payroll invariants hold across seeded runs with people, faults, lost deliveries and restarts", async () => {
  const report = await checkInvariants({ ...payrollInvariants, runs: 12 });
  assert.ok(report.ok, formatReport(report));
  assert.ok(report.checks > 400, `Only ${report.checks} checks ran.`);
});
