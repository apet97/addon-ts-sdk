import assert from "node:assert/strict";
import { test } from "node:test";
import { startTwin } from "./twin.js";

// The emulator's two seeded users. The owner installs the add-on and is the viewer.
const OWNER = "000000000000000000000002";
const OTHER = "0000000000000000000000b2";

let serial = 0;
/** A finished entry to seed the emulator with. Rates are in minor units. */
function entry(
  start: string,
  hours: number,
  more: {
    userId?: string;
    projectId?: string;
    billable?: boolean;
    rate?: number;
    cost?: number;
    currency?: string;
  } = {},
) {
  const { rate, cost, currency = "USD", ...fields } = more;
  const end = new Date(Date.parse(start) + hours * 3_600_000)
    .toISOString()
    .replace(".000Z", "Z");
  return {
    id: "5eed" + String(++serial).padStart(20, "0"),
    userId: OWNER,
    projectId: null,
    billable: false,
    description: "",
    tagIds: [],
    ...(rate !== undefined && { hourlyRate: { amount: rate, currency } }),
    ...(cost !== undefined && { costRate: { amount: cost, currency } }),
    timeInterval: { start, end, duration: `PT${hours * 3600}S` },
    ...fields,
  };
}

// The week of Monday 2026-11-02 in UTC. The owner reaches 30 hours only with the entries at both ends of
// the week. The other user has 29.75 hours and would pass 30 with either entry just outside the week.
const entries = () => [
  entry("2026-11-02T00:00:00Z", 2), // the first instant of the week
  entry("2026-11-03T08:00:00Z", 14),
  entry("2026-11-05T08:00:00Z", 13.75),
  entry("2026-11-08T23:30:00Z", 0.5), // the last half hour of the week
  entry("2026-11-01T23:30:00Z", 0.5, { userId: OTHER }), // before the week
  entry("2026-11-03T07:00:00Z", 15, { userId: OTHER }),
  entry("2026-11-05T07:00:00Z", 14.75, { userId: OTHER }),
  entry("2026-11-09T00:00:00Z", 5, { userId: OTHER }), // the next week
  {
    ...entry("2026-11-07T09:00:00Z", 4, { userId: OTHER }), // a running timer
    timeInterval: { start: "2026-11-07T09:00:00Z", end: null, duration: null },
  },
];

// Clockify reads the bounds of an entry list on the clock of the user who installed the add-on.
for (const timeZone of ["Europe/Belgrade", "America/New_York", "UTC"])
  test(`GET /api/under-hours, installed from ${timeZone}`, async (t) => {
    const twin = await startTwin(t, { timeZone, seed: { entries: entries() } });
    const underHours = async (weekStart: string) => {
      const reply = await twin.call("/api/under-hours?weekStart=" + weekStart);
      assert.equal(reply.status, 200, JSON.stringify(reply.body));
      return reply.body;
    };
    assert.deepEqual(await underHours("2026-11-02"), {
      weekStart: "2026-11-02",
      minimumHours: 30,
      users: [{ userId: OTHER, hours: 29.75, missingHours: 0.25 }],
    });
    // A user with nothing logged in the week misses the whole minimum.
    assert.deepEqual(await underHours("2026-11-09"), {
      weekStart: "2026-11-09",
      minimumHours: 30,
      users: [
        { userId: OWNER, hours: 0, missingHours: 30 },
        { userId: OTHER, hours: 5, missingHours: 25 },
      ],
    });

    const saved = await twin.clock.sendLifecycle("SETTINGS_UPDATED", {
      settings: [{ id: "minimumHours", name: "minimumHours", value: 35 }],
    });
    assert.ok(saved.ok, "SETTINGS_UPDATED answered " + saved.status);
    assert.deepEqual(await underHours("2026-11-02"), {
      weekStart: "2026-11-02",
      minimumHours: 35,
      users: [
        { userId: OTHER, hours: 29.75, missingHours: 5.25 },
        { userId: OWNER, hours: 30.25, missingHours: 4.75 },
      ],
    });

    const path = "/api/under-hours?weekStart=2026-11-02";
    assert.equal((await twin.call(path, { role: "member" })).status, 403);
    assert.equal((await twin.anonymous(path)).status, 401);
  });
