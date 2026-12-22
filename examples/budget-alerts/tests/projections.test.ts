import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkInvariants,
  formatInvariantReport,
  timeEntryFaults,
  timeEntrySteps,
} from "@apet97/clockify-addon-sdk/testing";

import { tokenCodec } from "../src/generated/codec.js";
import { addon } from "../src/generated/addon.js";

// The SDK checks that each projection equals Clockify's time entries once its hourly job has run. Add your own
// rules to invariants, for example that a stored total equals the rows.
test("the projection equals Clockify's time entries after changes, lost webhooks and failed requests", async () => {
  const report = await checkInvariants({
    addon,
    env: {
      codec: tokenCodec(
        Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
          "base64",
        ),
      ),
    },

    invariants: [],
    steps: timeEntrySteps,
    faults: timeEntryFaults,
  });
  assert.ok(report.ok, formatInvariantReport(report));
});
