import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { OTHER, OWNER, entry, near } from "../grader/fixtures.mjs";
import { check, openTwin } from "../grader/twin.mjs";

// The week of Monday 2026-11-02, in UTC. Each user has an entry just inside each end of the week and one just
// outside each end. Those four last a different power of two each, so any mix of boundary mistakes moves a total.
const at = (user, start, hours) => entry({ user, start, hours });
const entries = [
  at(OWNER, "2026-11-01T23:30:00Z", 0.5), // 30 minutes before the week: out
  at(OWNER, "2026-11-02T00:30:00Z", 1), // Monday 00:30: in
  at(OWNER, "2026-11-04T09:00:00Z", 8),
  at(OWNER, "2026-11-06T13:00:00Z", 3.5),
  at(OWNER, "2026-11-08T23:30:00Z", 0.25), // Sunday 23:30: in
  at(OWNER, "2026-11-09T00:30:00Z", 2), // 30 minutes after the week: out
  at(OTHER, "2026-11-01T23:30:00Z", 0.25), // out
  at(OTHER, "2026-11-02T00:30:00Z", 2), // in
  at(OTHER, "2026-11-05T10:00:00Z", 6),
  at(OTHER, "2026-11-08T23:30:00Z", 0.5), // in
  at(OTHER, "2026-11-09T00:30:00Z", 1), // out
  {
    ...at(OTHER, "2026-11-03T09:00:00Z", 4), // a running timer
    timeInterval: { start: "2026-11-03T09:00:00Z", end: null, duration: null },
  },
];
// The installing user is west of UTC in one workspace and east of it in the other.
let west, east;
before(async () => {
  west = await openTwin({ timeZone: "America/Los_Angeles", seed: { entries } });
  east = await openTwin({ timeZone: "Pacific/Auckland", seed: { entries } });
  await west.install();
  await east.install();
});
after(() => Promise.all([west?.close(), east?.close()]));

async function payroll(twin, weekStart, expected) {
  const { status, body } = await twin.call(
    `/api/payroll?weekStart=${weekStart}`,
  );
  await check("read", () => {
    assert.equal(status, 200, `answered ${status}`);
    assert.equal(body.weekStart, weekStart);
    const ids = body.users.map((row) => row.userId);
    assert.deepEqual(ids, [...ids].sort(), "ordered by userId");
  });
  await check("time", () => {
    const got = body.users.map((row) => `${row.userId} ${row.hours}`);
    assert.equal(body.users.length, expected.length, `users: ${got}`);
    expected.forEach(([userId, hours], index) => {
      assert.equal(body.users[index].userId, userId);
      assert.ok(near(body.users[index].hours, hours), `users: ${got}`);
    });
  });
}
const week = [
  [OWNER, 12.75],
  [OTHER, 8.5],
];

test("the week's hours when the add-on was installed from Los Angeles", () =>
  payroll(west, "2026-11-02", week));

test("the week's hours when the add-on was installed from Auckland", () =>
  payroll(east, "2026-11-02", week));

test("the weeks before and after hold only their own entries", async () => {
  await payroll(east, "2026-10-26", [
    [OWNER, 0.5],
    [OTHER, 0.25],
  ]);
  await payroll(west, "2026-11-09", [
    [OWNER, 2],
    [OTHER, 1],
  ]);
});

test("a week without finished entries lists nobody", () =>
  payroll(west, "2026-11-16", []));
