// What the doctor says and shows, compared with the records it read, in workspaces that differ in one input that the
// seeded runs of invariants.test.ts hold fixed or vary at random. Every cause is planted and the doctor is asked about
// anything, so every kind of record is cited. The workspace is in USD.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkInvariants,
  formatInvariantReport,
} from "@apet97/clockify-addon-sdk/testing";
import { addon } from "../src/generated/addon.js";
import {
  doctorInvariants,
  PLANTABLE,
  type DoctorOptions,
} from "./invariants.js";

const WORKSPACES: Readonly<Record<string, DoctorOptions>> = {
  "every cause planted": {},
  // No rate changed, so reading the project's rate names a change that did not happen.
  "a member with their own rate on the project": {
    memberRate: () => true,
    plant: () => new Set(PLANTABLE.filter((cause) => cause !== "rate-change")),
  },
  "reports that do not round": { roundingInReports: () => false },
  "a rounding step of 10 minutes": { roundMinutes: () => "10" },
  "a second period": { period: () => 1 },
};

for (const [what, options] of Object.entries(WORKSPACES))
  test(`the doctor says what it read in a workspace with ${what}`, async () => {
    const report = await checkInvariants({
      addon,
      ...doctorInvariants(addon, {
        plant: () => new Set(PLANTABLE),
        symptoms: ["any"],
        ...options,
      }),
      setting: { currency: "USD" },
      faults: [],
      runs: 1,
    });
    assert.ok(report.ok, formatInvariantReport(report));
  });
