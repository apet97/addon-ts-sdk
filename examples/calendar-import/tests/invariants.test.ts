import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkInvariants,
  formatInvariantReport,
} from "@apet97/clockify-addon-sdk/testing";
import { addon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";
import { invariants } from "../workflow/invariants.js";

// --workflow verify runs these invariants itself, from the approved file, so they do not run twice.
const skip = process.env.CLOCKIFY_WORKFLOW_RUNS_INVARIANTS !== undefined;

test(
  "the approved invariants hold across seeded runs with faults and removal",
  { skip },
  async (t) => {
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
    });
    const text = formatInvariantReport(report);
    t.diagnostic(text);
    assert.ok(report.ok, text);
  },
);
