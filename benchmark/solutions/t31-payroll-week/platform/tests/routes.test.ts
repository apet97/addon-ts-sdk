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

// The week of Monday 2026-11-02 in UTC, with an entry just inside and just outside each end.
const entries = () => [
  entry("2026-11-01T23:30:00Z", 0.5), // before the week
  entry("2026-11-02T00:00:00Z", 1), // the first instant of the week
  entry("2026-11-04T09:00:00Z", 8),
  entry("2026-11-08T23:30:00Z", 0.25), // the last half hour of the week
  entry("2026-11-09T00:00:00Z", 2), // the first instant of the next week
  entry("2026-11-01T23:30:00Z", 0.25, { userId: OTHER }),
  entry("2026-11-05T10:00:00Z", 6.005, { userId: OTHER }),
  {
    ...entry("2026-11-03T09:00:00Z", 4, { userId: OTHER }), // a running timer
    timeInterval: { start: "2026-11-03T09:00:00Z", end: null, duration: null },
  },
];

// Clockify reads the bounds of an entry list on the clock of the user who installed the add-on.
for (const timeZone of ["America/Los_Angeles", "Pacific/Auckland", "UTC"])
  test(`GET /api/payroll, installed from ${timeZone}`, async (t) => {
    const twin = await startTwin(t, { timeZone, seed: { entries: entries() } });
    const payroll = async (weekStart: string) => {
      const reply = await twin.call("/api/payroll?weekStart=" + weekStart);
      assert.equal(reply.status, 200, JSON.stringify(reply.body));
      return reply.body;
    };
    assert.deepEqual(await payroll("2026-11-02"), {
      weekStart: "2026-11-02",
      users: [
        { userId: OWNER, hours: 9.25 },
        { userId: OTHER, hours: 6.01 },
      ],
    });
    assert.deepEqual(await payroll("2026-10-26"), {
      weekStart: "2026-10-26",
      users: [
        { userId: OWNER, hours: 0.5 },
        { userId: OTHER, hours: 0.25 },
      ],
    });
    assert.deepEqual(await payroll("2026-11-09"), {
      weekStart: "2026-11-09",
      users: [{ userId: OWNER, hours: 2 }],
    });
    assert.deepEqual(await payroll("2026-11-16"), {
      weekStart: "2026-11-16",
      users: [],
    });

    const path = "/api/payroll?weekStart=2026-11-02";
    assert.equal((await twin.call(path, { role: "member" })).status, 403);
    assert.equal((await twin.anonymous(path)).status, 401);
  });
