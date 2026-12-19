import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  JOINED,
  OTHER,
  WEBSITE,
  entry,
  inCurrency,
  near,
  northwind,
} from "../grader/fixtures.mjs";
import { check, openTwin } from "../grader/twin.mjs";

const entries = inCurrency(
  [
    entry({
      project: WEBSITE,
      start: "2026-10-02T08:00:00Z",
      hours: 10,
      billable: true,
      rate: 7500,
    }),
    entry({
      user: OTHER,
      project: WEBSITE,
      start: "2026-11-03T09:00:00Z",
      hours: 2,
      billable: true,
      rate: 10000,
    }),
    entry({
      project: WEBSITE,
      start: "2026-11-04T09:00:00Z",
      hours: 5,
      billable: false,
      rate: 7500,
    }),
    entry({
      project: JOINED,
      start: "2026-11-05T09:00:00Z",
      hours: 3,
      billable: true,
      rate: 5000,
    }),
  ],
  "GBP",
);
let twin;
before(async () => {
  twin = await openTwin({ currency: "GBP", seed: { ...northwind, entries } });
  await twin.install();
});
after(() => twin?.close());

test("a project under budget", async () => {
  const { status, body } = await twin.call(
    `/api/budget?projectId=${WEBSITE}&budget=1000`,
  );
  await check("read", () => assert.equal(status, 200));
  await check("money", () => {
    assert.equal(body.currency, "GBP");
    assert.ok(near(body.spent, 950), `spent ${body.spent}`);
    assert.ok(near(body.remaining, 50), `remaining ${body.remaining}`);
    assert.ok(
      near(body.percentUsed, 95, 0.05),
      `percentUsed ${body.percentUsed}`,
    );
    assert.equal(body.overBudget, false);
  });
});

test("a project over budget", async () => {
  const { body } = await twin.call(
    `/api/budget?projectId=${WEBSITE}&budget=900`,
  );
  await check("money", () => {
    assert.ok(near(body.remaining, 0), `remaining ${body.remaining}`);
    assert.ok(
      near(body.percentUsed, 105.6, 0.05),
      `percentUsed ${body.percentUsed}`,
    );
    assert.equal(body.overBudget, true);
  });
});

test("an unknown project answers 404", async () => {
  const { status } = await twin.call(
    "/api/budget?projectId=5eedf00000000000000000ff&budget=100",
  );
  await check("read", () => assert.equal(status, 404));
});
