import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { OTHER, entry } from "../grader/fixtures.mjs";
import { check, openTwin } from "../grader/twin.mjs";

const at = (index, hour) =>
  new Date(Date.UTC(2026, 10, 1 + (index % 28), hour, (index * 7) % 60))
    .toISOString()
    .replace(".000Z", "Z");
const entries = [
  ...Array.from({ length: 120 }, (_, index) =>
    entry({ start: at(index, 6 + Math.floor(index / 28)), hours: 0.25 }),
  ),
  ...Array.from({ length: 35 }, (_, index) =>
    entry({
      user: OTHER,
      start: at(index, 14 + Math.floor(index / 28)),
      hours: 0.5,
    }),
  ),
  ...Array.from({ length: 10 }, (_, index) =>
    entry({
      start: `2026-12-${String(index + 1).padStart(2, "0")}T09:00:00Z`,
      hours: 1,
    }),
  ),
];
let twin;
before(async () => {
  twin = await openTwin({ seed: { entries } });
  await twin.install();
});
after(() => twin?.close());

test("the count covers every page", async () => {
  const { status, body } = await twin.call(
    "/api/entry-count?start=2026-11-01&end=2026-11-30",
  );
  await check("read", () => {
    assert.equal(status, 200);
    assert.deepEqual(body, { count: 155 });
  });
});

test("the count is exact when Clockify answers 429", async () => {
  twin.emulator.inject({ kind: "clockify-429", retryAfter: 1, remaining: 2 });
  const { status, body } = await twin.call(
    "/api/entry-count?start=2026-11-01&end=2026-11-30",
  );
  await check("resilience", () => {
    assert.equal(status, 200);
    assert.deepEqual(body, { count: 155 });
  });
});
