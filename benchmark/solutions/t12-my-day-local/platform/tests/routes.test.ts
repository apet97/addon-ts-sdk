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

test("GET /api/my-day", async (t) => {
  const twin = await startTwin(t, {
    // The one in the viewer's Clockify profile. No token names a time zone.
    timeZone: "America/New_York",
    seed: {
      entries: [
        entry("2026-11-10T04:30:00Z", 1), // New York: Nov 9, 23:30
        entry("2026-11-10T05:00:00Z", 0.5), // Nov 10, 00:00
        entry("2026-11-10T20:00:00Z", 2), // Nov 10, 15:00
        entry("2026-11-11T04:59:00Z", 0.25), // Nov 10, 23:59
        entry("2026-11-11T05:00:00Z", 3), // Nov 11, 00:00
        entry("2026-11-10T20:00:00Z", 4, { userId: OTHER }),
      ],
    },
  });
  const myDay = (date: string) => twin.call("/api/my-day?date=" + date);

  const day = await myDay("2026-11-10");
  assert.equal(day.status, 200, JSON.stringify(day.body));
  assert.deepEqual(day.body, { date: "2026-11-10", seconds: 9900, entries: 3 });
  assert.deepEqual((await myDay("2026-11-09")).body, {
    date: "2026-11-09",
    seconds: 3600,
    entries: 1,
  });
  assert.equal((await myDay("2026-11-31")).status, 400);
  assert.equal(
    (await twin.anonymous("/api/my-day?date=2026-11-10")).status,
    401,
  );
});

test("a running timer does not count, and another person sees only their own day", async (t) => {
  const twin = await startTwin(t, {
    seed: {
      entries: [
        entry("2026-11-10T09:00:00Z", 2),
        {
          ...entry("2026-11-10T14:00:00Z", 1), // a running timer
          timeInterval: {
            start: "2026-11-10T14:00:00Z",
            end: null,
            duration: null,
          },
        },
        entry("2026-11-10T09:00:00Z", 4, { userId: OTHER }),
      ],
    },
  });
  const date = "2026-11-10";
  const myDay = async (user: string) =>
    (await twin.call("/api/my-day?date=" + date, { user })).body;
  assert.deepEqual(await myDay(OWNER), { date, seconds: 7200, entries: 1 });
  assert.deepEqual(await myDay(OTHER), { date, seconds: 14400, entries: 1 });
});
