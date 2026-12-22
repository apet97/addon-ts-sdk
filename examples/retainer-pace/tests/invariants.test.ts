import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkInvariants,
  formatInvariantReport,
} from "@apet97/clockify-addon-sdk/testing";
import { addon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";
import { retainerInvariants } from "./invariants.js";

const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32)));

test("the retainers agree with Clockify in every world", async () => {
  const report = await checkInvariants({
    addon,
    env: { codec: tokenCodec(secret.toString("base64")) },
    ...retainerInvariants,
  });
  assert.ok(report.ok, formatInvariantReport(report));
});
