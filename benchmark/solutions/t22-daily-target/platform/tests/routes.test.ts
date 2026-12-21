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

test("GET /api/target", async (t) => {
  const twin = await startTwin(t, {
    seed: {
      entries: [
        entry("2026-11-02T00:00:00Z", 2),
        entry("2026-11-02T23:59:00Z", 4.5),
        entry("2026-11-03T00:00:00Z", 1),
        entry("2026-11-02T08:00:00Z", 3, { userId: OTHER }),
      ],
    },
  });
  const target = async () => {
    const { status, body } = await twin.call("/api/target?date=2026-11-02");
    assert.equal(status, 200, JSON.stringify(body));
    return body;
  };
  assert.deepEqual(await target(), {
    targetHours: 8,
    loggedHours: 6.5,
    remainingHours: 1.5,
  });

  const saved = await twin.clock.sendLifecycle("SETTINGS_UPDATED", {
    settings: [{ id: "dailyTargetHours", name: "dailyTargetHours", value: 6 }],
  });
  assert.ok(saved.ok, "SETTINGS_UPDATED answered " + saved.status);
  assert.deepEqual(await target(), {
    targetHours: 6,
    loggedHours: 6.5,
    remainingHours: 0,
  });

  assert.equal((await twin.call("/api/target?date=2-11-2026")).status, 400);
  assert.equal(
    (await twin.anonymous("/api/target?date=2026-11-02")).status,
    401,
  );
});
