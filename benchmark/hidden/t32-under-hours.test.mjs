import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { OTHER, OWNER, entry, near } from "../grader/fixtures.mjs";
import { check, openTwin } from "../grader/twin.mjs";

// The week of Monday 2026-11-02, in UTC. The owner reaches 30 hours only with both entries at the ends of the
// week (30.25). The other user has 29.75 hours, and would pass 30 with either entry just outside the week.
const at = (user, start, hours) => entry({ user, start, hours });
const days = (user, hour, last) => [
  ...["03", "04", "05"].map((day) => at(user, `2026-11-${day}T${hour}Z`, 8)),
  at(user, `2026-11-06T${hour}Z`, last),
];
const entries = [
  ...days(OWNER, "08:00:00", 3.75), // 27.75 hours
  at(OWNER, "2026-11-02T00:30:00Z", 2), // Monday 00:30: in
  at(OWNER, "2026-11-08T23:30:00Z", 0.5), // Sunday 23:30: in
  ...days(OTHER, "07:00:00", 5.75), // 29.75 hours
  at(OTHER, "2026-11-01T23:30:00Z", 0.5), // 30 minutes before the week: out
  at(OTHER, "2026-11-09T00:30:00Z", 5), // 30 minutes after the week: out
  {
    ...at(OTHER, "2026-11-07T09:00:00Z", 4), // a running timer
    timeInterval: { start: "2026-11-07T09:00:00Z", end: null, duration: null },
  },
];
// The installing user is east of UTC in one workspace and west of it in the other.
let east, west;
before(async () => {
  east = await openTwin({ timeZone: "Europe/Belgrade", seed: { entries } });
  west = await openTwin({ timeZone: "America/New_York", seed: { entries } });
  await east.install();
  await west.install();
});
after(() => Promise.all([east?.close(), west?.close()]));

/** `expected` rows are [userId, hours, missingHours], most missing first. */
async function underHours(twin, weekStart, minimum, expected) {
  const { status, body } = await twin.call(
    `/api/under-hours?weekStart=${weekStart}`,
  );
  await check("read", () => {
    assert.equal(status, 200, `answered ${status}`);
    assert.equal(body.weekStart, weekStart);
  });
  await check(minimum === 30 ? "read" : "lifecycle", () =>
    assert.equal(body.minimumHours, minimum),
  );
  const got = body.users.map(
    (row) => `${row.userId} ${row.hours} ${row.missingHours}`,
  );
  const ids = (rows) => rows.map((row) => row.userId ?? row[0]);
  await check("time", () =>
    assert.deepEqual(ids(body.users).sort(), ids(expected).sort(), `${got}`),
  );
  await check("read", () =>
    assert.deepEqual(ids(body.users), ids(expected), "most missing first"),
  );
  await check("time", () =>
    expected.forEach(([, hours, missing], index) => {
      assert.ok(near(body.users[index].hours, hours), `users: ${got}`);
      assert.ok(near(body.users[index].missingHours, missing), `users: ${got}`);
    }),
  );
}

test("under 30 hours when the add-on was installed from Belgrade", () =>
  underHours(east, "2026-11-02", 30, [[OTHER, 29.75, 0.25]]));

test("under 30 hours when the add-on was installed from New York", () =>
  underHours(west, "2026-11-02", 30, [[OTHER, 29.75, 0.25]]));

test("a user with nothing logged in the week misses the whole minimum", () =>
  underHours(east, "2026-11-09", 30, [
    [OWNER, 0, 30],
    [OTHER, 5, 25],
  ]));

test("a new minimum applies, most missing first", async () => {
  await west.settings([
    { id: "minimumHours", name: "minimumHours", value: 35 },
  ]);
  await underHours(west, "2026-11-02", 35, [
    [OTHER, 29.75, 5.25],
    [OWNER, 30.25, 4.75],
  ]);
});
