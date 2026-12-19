import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { OTHER, entry, near } from "../grader/fixtures.mjs";
import { check, openTwin } from "../grader/twin.mjs";

const entries = [
  entry({
    start: "2026-11-02T09:00:00Z",
    hours: 2,
    billable: true,
    rate: 10000,
    cost: 4000,
  }),
  entry({
    start: "2026-11-03T09:00:00Z",
    hours: 1,
    billable: false,
    rate: 10000,
    cost: 4000,
  }),
  entry({
    user: OTHER,
    start: "2026-11-04T09:00:00Z",
    hours: 3,
    billable: true,
    rate: 5000,
  }),
  entry({
    start: "2026-11-05T09:00:00Z",
    hours: 1.5,
    billable: true,
    cost: 3000,
  }),
  entry({
    start: "2026-12-05T09:00:00Z",
    hours: 5,
    billable: true,
    rate: 10000,
    cost: 4000,
  }),
];
let twin;
before(async () => {
  twin = await openTwin({ seed: { entries } });
  await twin.install();
});
after(() => twin?.close());

test("revenue, cost and profit for November", async () => {
  const { status, body } = await twin.call(
    "/api/profit?start=2026-11-01&end=2026-11-30",
  );
  await check("read", () => assert.equal(status, 200));
  await check("money", () => {
    assert.equal(body.currency, "USD");
    assert.ok(near(body.revenue, 350), `revenue ${body.revenue}`);
    assert.ok(near(body.cost, 165), `cost ${body.cost}`);
    assert.ok(near(body.profit, 185), `profit ${body.profit}`);
  });
});

test("a loss-making day has negative profit", async () => {
  const { body } = await twin.call(
    "/api/profit?start=2026-11-03&end=2026-11-03",
  );
  await check("money", () =>
    assert.ok(near(body.profit, -40), `profit ${body.profit}`),
  );
});
