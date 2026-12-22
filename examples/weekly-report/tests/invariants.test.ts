import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkInvariants,
  formatInvariantReport,
} from "@apet97/clockify-addon-sdk/testing";
import { addon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";
import { reportInvariants } from "./invariants.js";

const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32)));

test("a report that hides the money of a paid workspace breaks the rule on new reports", async () => {
  const report = await checkInvariants({
    addon,
    env: { codec: tokenCodec(secret.toString("base64")) },
    ...reportInvariants,
    setting: { currency: "JPY", plan: "PRO" },
    runs: 1,
    // The add-on takes the amounts as refused, although Clockify gives them on this plan.
    async transport(request, next) {
      const refused =
        request.url.endsWith("/reports/detailed") &&
        !(await request.clone().text()).includes("HIDE_AMOUNT");
      return refused
        ? Response.json({ code: 403, message: "Forbidden" }, { status: 403 })
        : next(request);
    },
  });
  assert.equal(
    report.failures[0]?.invariant,
    "a new report says what Clockify holds in its week",
    formatInvariantReport(report),
  );
});

test("the reports agree with Clockify in every world", async () => {
  const report = await checkInvariants({
    addon,
    env: { codec: tokenCodec(secret.toString("base64")) },
    ...reportInvariants,
  });
  assert.ok(report.ok, formatInvariantReport(report));
});
