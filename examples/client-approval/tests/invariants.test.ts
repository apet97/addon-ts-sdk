import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkInvariants,
  formatInvariantReport,
} from "@apet97/clockify-addon-sdk/testing";
import { addon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";
import { approvalInvariants } from "./invariants.js";

const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32)));

test("Clockify gets only what the approvers decided in every world", async () => {
  const report = await checkInvariants({
    addon,
    env: { codec: tokenCodec(secret.toString("base64")) },
    ...approvalInvariants,
  });
  assert.ok(report.ok, formatInvariantReport(report));
});
