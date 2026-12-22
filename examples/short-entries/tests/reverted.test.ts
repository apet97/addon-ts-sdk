import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkInvariants,
  formatInvariantReport,
} from "@apet97/clockify-addon-sdk/testing";
import { addon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";
import { invariants } from "../workflow/invariants.js";

// Seeds 63 and 146 change an entry back to a length it had before, with repeated deliveries. A delivery whose
// payload equals an earlier one is a real change, not a repeat, so the list must follow it. The seeds choose from the
// steps without these three.
const LATER = [
  "a user starts a timer and stops it",
  "a user deletes an entry and restores it",
  "a user splits an entry in half",
];

test("an entry changed back to an earlier length is listed as Clockify has it", async () => {
  for (const seed of [63, 146]) {
    const report = await checkInvariants({
      addon,
      env: {
        codec: tokenCodec(
          Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
            "base64",
          ),
        ),
      },
      ...invariants,
      steps: invariants.steps.filter(({ name }) => !LATER.includes(name)),
      faults: [{ kind: "webhook-repeat" }, { kind: "webhook-repeat" }],
      runs: 1,
      seed,
    });
    assert.ok(report.ok, formatInvariantReport(report));
  }
});
