import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { OTHER, entry, inCurrency, near } from "../grader/fixtures.mjs";
import { check, openTwin } from "../grader/twin.mjs";

const entries = inCurrency(
  [
    entry({
      start: "2026-11-02T09:00:00Z",
      hours: 2,
      billable: true,
      rate: 5000,
    }),
    entry({
      user: OTHER,
      start: "2026-11-03T09:00:00Z",
      hours: 1.5,
      billable: true,
      rate: 8000,
    }),
    entry({
      start: "2026-11-04T09:00:00Z",
      hours: 3,
      billable: false,
      rate: 5000,
    }),
    entry({ start: "2026-11-05T09:00:00Z", hours: 1, billable: true }),
    entry({
      start: "2026-12-01T09:00:00Z",
      hours: 2,
      billable: true,
      rate: 5000,
    }),
  ],
  "EUR",
);
let twin;
before(async () => {
  twin = await openTwin({ currency: "EUR", seed: { entries } });
  await twin.install();
});
after(() => twin?.close());

test("billable amount for November in EUR", async () => {
  const { status, body } = await twin.call(
    "/api/billable-amount?start=2026-11-01&end=2026-11-30",
  );
  await check("read", () => assert.equal(status, 200));
  await check("money", () => {
    assert.equal(body.currency, "EUR");
    assert.ok(near(body.amount, 220), `amount ${body.amount}`);
  });
});

test("a range with only non-billable time is zero", async () => {
  const { body } = await twin.call(
    "/api/billable-amount?start=2026-11-04&end=2026-11-04",
  );
  await check("money", () =>
    assert.ok(near(body.amount, 0), `amount ${body.amount}`),
  );
});
