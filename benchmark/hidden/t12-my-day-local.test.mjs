import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { OTHER, entry } from "../grader/fixtures.mjs";
import { check, openTwin } from "../grader/twin.mjs";

const entries = [
  entry({ start: "2026-11-10T03:00:00Z", hours: 1 }), // New York: Nov 9, 22:00
  entry({ start: "2026-11-10T07:00:00Z", hours: 0.25 }), // Nov 10, 02:00
  entry({ start: "2026-11-10T15:00:00Z", hours: 2 }), // Nov 10, 10:00
  entry({ start: "2026-11-11T04:30:00Z", hours: 0.5 }), // Nov 10, 23:30
  entry({ user: OTHER, start: "2026-11-10T15:00:00Z", hours: 3 }),
];
// The viewer installed the add-on and is in New York. Only their Clockify profile says so.
let twin;
before(async () => {
  twin = await openTwin({ timeZone: "America/New_York", seed: { entries } });
  await twin.install();
});
after(() => twin?.close());
const myDay = (date) => twin.call(`/api/my-day?date=${date}`);

test("Nov 10 in New York holds the viewer's three entries", async () => {
  const { status, body } = await myDay("2026-11-10");
  await check("read", () => assert.equal(status, 200));
  await check("time", () =>
    assert.deepEqual(body, { date: "2026-11-10", seconds: 9900, entries: 3 }),
  );
});

test("the evening entry belongs to Nov 9", async () => {
  const { body } = await myDay("2026-11-09");
  await check("time", () =>
    assert.deepEqual(body, { date: "2026-11-09", seconds: 3600, entries: 1 }),
  );
});
