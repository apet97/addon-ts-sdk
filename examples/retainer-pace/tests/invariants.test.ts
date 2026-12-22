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

test("an amount in yen that the add-on reads as cents breaks the amount rule", async () => {
  const report = await checkInvariants({
    addon,
    env: { codec: tokenCodec(secret.toString("base64")) },
    ...retainerInvariants,
    setting: { currency: "JPY", plan: "PRO" },
    // The add-on gets each amount a hundred times too large. The rule asks Clockify itself.
    async transport(request, next) {
      const answer = await next(request);
      if (!request.url.endsWith("/reports/detailed") || !answer.ok)
        return answer;
      return Response.json(
        JSON.parse(await answer.text(), (key, value: unknown) =>
          (key === "amount" || key === "value") && typeof value === "number"
            ? value * 100
            : value,
        ),
      );
    },
  });
  assert.equal(
    report.failures[0]?.invariant,
    "the amount of a retainer is what Clockify reports, or the page says that Clockify hides it",
    formatInvariantReport(report),
  );
});

test("the retainers agree with Clockify in every world", async () => {
  const report = await checkInvariants({
    addon,
    env: { codec: tokenCodec(secret.toString("base64")) },
    ...retainerInvariants,
  });
  assert.ok(report.ok, formatInvariantReport(report));
});
