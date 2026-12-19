import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkInvariants,
  formatInvariantReport,
} from "@apet97/clockify-addon-sdk/testing";
import { addon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";
import { invariants } from "../workflow/invariants.js";

test("the approved invariants hold across seeded runs with faults and removal", async () => {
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
  assert.ok(report.ok, formatInvariantReport(report));
});
