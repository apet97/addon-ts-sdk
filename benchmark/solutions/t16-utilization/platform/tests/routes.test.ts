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

test("GET /api/utilization", async (t) => {
  const twin = await startTwin(t, {
    seed: {
      entries: [
        entry("2026-11-02T08:00:00Z", 10),
        entry("2026-11-03T08:00:00Z", 2.5),
        entry("2026-12-03T08:00:00Z", 6, { userId: OTHER }),
      ],
    },
  });
  const path = (capacityHours: number) =>
    "/api/utilization?start=2026-11-01&end=2026-11-30&capacityHours=" +
    capacityHours;
  const { status, body } = await twin.call(path(40));
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(body, {
    users: [
      { userId: OWNER, name: "Mock User", hours: 12.5, utilization: 31.3 },
      { userId: OTHER, name: "Other User", hours: 0, utilization: 0 },
    ],
  });
  assert.equal((await twin.call(path(0))).status, 400);

  // An invited person and a member whom an admin deactivated are not active users of the workspace.
  const users = twin.clock.state.users as {
    id: string;
    memberships: { membershipStatus: string }[];
  }[];
  const [membership] = users.find((user) => user.id === OTHER)!.memberships;
  for (const status of ["PENDING", "INACTIVE"]) {
    membership!.membershipStatus = status;
    assert.deepEqual(
      (await twin.call(path(25))).body,
      {
        users: [
          { userId: OWNER, name: "Mock User", hours: 12.5, utilization: 50 },
        ],
      },
      status,
    );
  }

  assert.equal((await twin.call(path(40), { role: "member" })).status, 403);
  assert.equal((await twin.anonymous(path(40))).status, 401);
});

// Clockify reads the bounds of an entry list on the clock of the user who installed the add-on.
test("the dates are days in UTC, also when the add-on is installed from New York, and a running timer does not count", async (t) => {
  const twin = await startTwin(t, {
    timeZone: "America/New_York",
    seed: {
      entries: [
        entry("2026-11-01T23:59:00Z", 16), // the day before
        entry("2026-11-02T00:00:00Z", 2), // the first instant. New York: Nov 1, 19:00
        entry("2026-11-03T23:59:00Z", 4, { userId: OTHER }), // the last minute
        entry("2026-11-04T00:00:00Z", 8, { userId: OTHER }), // the next day. New York: Nov 3, 19:00
        {
          ...entry("2026-11-03T09:00:00Z", 1), // a running timer
          timeInterval: {
            start: "2026-11-03T09:00:00Z",
            end: null,
            duration: null,
          },
        },
      ],
    },
  });
  const { body } = await twin.call(
    "/api/utilization?start=2026-11-02&end=2026-11-03&capacityHours=40",
  );
  assert.deepEqual(body, {
    users: [
      { userId: OWNER, name: "Mock User", hours: 2, utilization: 5 },
      { userId: OTHER, name: "Other User", hours: 4, utilization: 10 },
    ],
  });
});
