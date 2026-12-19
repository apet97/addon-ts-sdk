import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { OTHER, entry, near } from "../grader/fixtures.mjs";
import { check, openTwin } from "../grader/twin.mjs";

// Tokyo is UTC+9. The viewer's weeks start on Sunday: Nov 8 to Nov 14 (Tokyo).
const entries = [
  entry({ start: "2026-11-07T16:00:00Z", hours: 2 }), // Sun Nov 8, 01:00 Tokyo: in
  entry({ start: "2026-11-07T14:00:00Z", hours: 1 }), // Sat Nov 7, 23:00 Tokyo: out
  entry({ start: "2026-11-10T00:00:00Z", hours: 3.5 }), // in
  entry({ start: "2026-11-14T14:30:00Z", hours: 1 }), // Sat Nov 14, 23:30 Tokyo: in
  entry({ start: "2026-11-14T15:30:00Z", hours: 1 }), // Sun Nov 15, 00:30 Tokyo: out
  entry({ user: OTHER, start: "2026-11-10T00:00:00Z", hours: 5 }),
];
let twin;
before(async () => {
  twin = await openTwin({ timeZone: "Asia/Tokyo", seed: { entries } });
  twin.emulator.state.users.find(
    (user) => user.id === twin.userId,
  ).settings.weekStart = "SUNDAY";
  await twin.install();
});
after(() => twin?.close());

test("the week follows the viewer's week start and time zone", async () => {
  const { status, body } = await twin.call("/api/week-total?date=2026-11-11");
  await check("read", () => assert.equal(status, 200));
  await check("time", () => {
    assert.equal(body.weekStart, "2026-11-08");
    assert.ok(near(body.hours, 6.5), `hours ${body.hours}`);
  });
});

test("a Sunday date starts its own week", async () => {
  const { body } = await twin.call("/api/week-total?date=2026-11-15");
  await check("time", () => {
    assert.equal(body.weekStart, "2026-11-15");
    assert.ok(near(body.hours, 1), `hours ${body.hours}`);
  });
});
