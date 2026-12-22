import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkInvariants,
  formatInvariantReport,
} from "@apet97/clockify-addon-sdk/testing";
import { addon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";
import { importInvariants } from "./invariants.js";
import { JOB_OPTIONS } from "./lab.js";

const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32)));

test("an import agrees with Clockify in every world", async () => {
  const report = await checkInvariants({
    addon,
    env: {
      codec: tokenCodec(secret.toString("base64")),
      jobOptions: JOB_OPTIONS,
    },
    ...importInvariants,
  });
  assert.ok(report.ok, formatInvariantReport(report));
});
