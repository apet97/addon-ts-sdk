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

test("GET /api/entry-count", async (t) => {
  // The owner's 230 entries need more than one page of 200.
  const at = (index: number) =>
    new Date(Date.UTC(2026, 10, 1 + (index % 30), index % 24, index % 60))
      .toISOString()
      .replace(".000Z", "Z");
  const twin = await startTwin(t, {
    seed: {
      entries: [
        ...Array.from({ length: 230 }, (_, index) => entry(at(index), 0.25)),
        ...Array.from({ length: 20 }, (_, index) =>
          entry(at(index), 0.5, { userId: OTHER }),
        ),
        entry("2026-10-31T23:30:00Z", 1),
        entry("2026-12-01T00:00:00Z", 1),
      ],
    },
  });
  const november = "/api/entry-count?start=2026-11-01&end=2026-11-30";
  const { status, body } = await twin.call(november);
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(body, { count: 250 });

  // Clockify refuses two requests for its rate limit: the count is still exact.
  twin.clock.inject({ kind: "clockify-429", retryAfter: 1, remaining: 2 });
  const limited = await twin.call(november);
  assert.equal(limited.status, 200, JSON.stringify(limited.body));
  assert.deepEqual(limited.body, { count: 250 });

  assert.equal((await twin.call(november, { role: "member" })).status, 403);
  assert.equal((await twin.anonymous(november)).status, 401);
});

// Clockify reads the bounds of an entry list on the clock of the user who installed the add-on.
test("the dates are days in UTC, also when the add-on is installed from New York, and a running timer does not count", async (t) => {
  const twin = await startTwin(t, {
    timeZone: "America/New_York",
    seed: {
      entries: [
        entry("2026-11-01T23:59:00Z", 16), // the day before
        entry("2026-11-02T00:00:00Z", 2), // the first instant. New York: Nov 1, 19:00
        entry("2026-11-02T00:01:00Z", 2), // two at the start, so that shifted days have another count
        entry("2026-11-03T23:59:00Z", 4), // the last minute
        entry("2026-11-04T00:00:00Z", 8), // the next day. New York: Nov 3, 19:00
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
    "/api/entry-count?start=2026-11-02&end=2026-11-03",
  );
  assert.deepEqual(body, { count: 3 });
});
