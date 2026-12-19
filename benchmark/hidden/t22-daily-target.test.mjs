import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { OTHER, entry, near } from "../grader/fixtures.mjs";
import { check, openTwin } from "../grader/twin.mjs";

const entries = [
  entry({ start: "2026-11-02T08:00:00Z", hours: 2 }),
  entry({ start: "2026-11-02T11:00:00Z", hours: 4.5 }),
  entry({ user: OTHER, start: "2026-11-02T08:00:00Z", hours: 3 }),
  entry({ start: "2026-11-03T08:00:00Z", hours: 1 }),
];
let twin;
before(async () => {
  twin = await openTwin({ seed: { entries } });
  await twin.install();
});
after(() => twin?.close());

const target = async () => {
  const { status, body } = await twin.call("/api/target?date=2026-11-02");
  assert.equal(status, 200);
  return body;
};

test("progress against the default 8-hour target", async () => {
  const body = await check("read", target);
  await check("read", () => {
    assert.ok(near(body.targetHours, 8));
    assert.ok(near(body.loggedHours, 6.5));
    assert.ok(near(body.remainingHours, 1.5));
  });
});

test("a saved target is used and remaining never goes below 0", async () => {
  await twin.settings([
    { id: "dailyTargetHours", name: "dailyTargetHours", value: 6 },
  ]);
  const body = await check("lifecycle", target);
  await check("lifecycle", () => {
    assert.ok(near(body.targetHours, 6));
    assert.ok(near(body.remainingHours, 0));
  });
});
