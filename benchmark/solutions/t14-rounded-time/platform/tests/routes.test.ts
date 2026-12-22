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

test("GET /api/rounded", async (t) => {
  const exact = entry("2026-11-03T09:00:00Z", 0.5);
  const long = entry("2026-11-05T09:00:00Z", 1.775); // 106.5 minutes
  const over = entry("2026-11-02T09:00:00Z", 31 / 60);
  const short = entry("2026-11-04T09:00:00Z", 30 / 3600); // 30 seconds
  const twin = await startTwin(t, {
    seed: {
      entries: [
        exact,
        long,
        over,
        short,
        entry("2026-12-01T00:00:00Z", 1), // the day after the range
        entry("2026-11-02T12:00:00Z", 1, { userId: OTHER }),
      ],
    },
  });
  const { status, body } = await twin.call(
    "/api/rounded?start=2026-11-01&end=2026-11-30",
  );
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(body, {
    entries: [
      { id: over.id, minutes: 31, roundedMinutes: 45 },
      { id: exact.id, minutes: 30, roundedMinutes: 30 },
      { id: short.id, minutes: 0.5, roundedMinutes: 15 },
      { id: long.id, minutes: 106.5, roundedMinutes: 120 },
    ],
    totalRoundedMinutes: 210,
  });
  assert.equal(
    (await twin.call("/api/rounded?start=2026-11-30&end=2026-11-01")).status,
    400,
  );
  assert.equal(
    (await twin.anonymous("/api/rounded?start=2026-11-01&end=2026-11-30"))
      .status,
    401,
  );
});

// Clockify reads the bounds of an entry list on the clock of the user who installed the add-on.
test("the dates are days in UTC, also when the add-on is installed from New York, and a running timer does not count", async (t) => {
  const first = entry("2026-11-02T00:00:00Z", 2); // New York: Nov 1, 19:00
  const last = entry("2026-11-03T23:59:00Z", 4);
  const theirs = entry("2026-11-03T12:00:00Z", 1, { userId: OTHER });
  const twin = await startTwin(t, {
    timeZone: "America/New_York",
    seed: {
      entries: [
        entry("2026-11-01T23:59:00Z", 16), // the day before
        first,
        last,
        theirs,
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
  const rounded = async (user: string) =>
    (await twin.call("/api/rounded?start=2026-11-02&end=2026-11-03", { user }))
      .body;
  assert.deepEqual(await rounded(OWNER), {
    entries: [
      { id: first.id, minutes: 120, roundedMinutes: 120 },
      { id: last.id, minutes: 240, roundedMinutes: 240 },
    ],
    totalRoundedMinutes: 360,
  });
  assert.deepEqual(await rounded(OTHER), {
    entries: [{ id: theirs.id, minutes: 60, roundedMinutes: 60 }],
    totalRoundedMinutes: 60,
  });
});
