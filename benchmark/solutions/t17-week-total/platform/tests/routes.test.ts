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

test("GET /api/week-total", async (t) => {
  // Tokyo is UTC+9 all year.
  const twin = await startTwin(t, {
    timeZone: "Asia/Tokyo",
    seed: {
      entries: [
        entry("2026-11-07T14:59:00Z", 1), // Tokyo: Sat Nov 7, 23:59
        entry("2026-11-07T15:00:00Z", 2), // Sun Nov 8, 00:00
        entry("2026-11-14T14:30:00Z", 0.5), // Sat Nov 14, 23:30
        entry("2026-11-14T15:00:00Z", 4), // Sun Nov 15, 00:00
        entry("2026-11-10T00:00:00Z", 5, { userId: OTHER }),
      ],
    },
  });
  const viewer = (
    twin.clock.state.users as { id: string; settings: { weekStart: string } }[]
  ).find((user) => user.id === twin.clock.userId)!;
  const week = async (date: string) => {
    const { status, body } = await twin.call("/api/week-total?date=" + date);
    assert.equal(status, 200, JSON.stringify(body));
    return body;
  };

  viewer.settings.weekStart = "SUNDAY";
  assert.deepEqual(await week("2026-11-11"), {
    weekStart: "2026-11-08",
    hours: 2.5,
  });
  // A date on the week-start day starts its own week.
  assert.deepEqual(await week("2026-11-15"), {
    weekStart: "2026-11-15",
    hours: 4,
  });
  viewer.settings.weekStart = "MONDAY";
  assert.deepEqual(await week("2026-11-11"), {
    weekStart: "2026-11-09",
    hours: 4.5,
  });

  assert.equal((await twin.call("/api/week-total?date=today")).status, 400);
  assert.equal(
    (await twin.anonymous("/api/week-total?date=2026-11-11")).status,
    401,
  );
});

test("a running timer does not count, and another person sees only their own week", async (t) => {
  const twin = await startTwin(t, {
    seed: {
      entries: [
        entry("2026-11-11T09:00:00Z", 2),
        {
          ...entry("2026-11-11T14:00:00Z", 1), // a running timer
          timeInterval: {
            start: "2026-11-11T14:00:00Z",
            end: null,
            duration: null,
          },
        },
        entry("2026-11-11T09:00:00Z", 4, { userId: OTHER }),
      ],
    },
  });
  const hours = async (user: string) =>
    (await twin.call("/api/week-total?date=2026-11-11", { user })).body.hours;
  assert.equal(await hours(OWNER), 2);
  assert.equal(await hours(OTHER), 4);
});
