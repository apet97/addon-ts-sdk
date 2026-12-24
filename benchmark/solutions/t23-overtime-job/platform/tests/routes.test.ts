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

const WEEK = "2026-11-02";
const result = "/api/overtime?weekStart=" + WEEK;

/** Repeat `read` until `done` accepts its reply: a run ends a moment after its action answered. */
async function eventually<T>(
  read: () => Promise<T>,
  done: (reply: T) => boolean,
) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const reply = await read();
    if (done(reply)) return reply;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("The run did not finish.");
}

test("an overtime run keeps the users above the weekly limit", async (t) => {
  const twin = await startTwin(t, {
    seed: {
      entries: [
        entry("2026-11-01T23:00:00Z", 6), // before the week
        ...["02", "03", "04", "05", "06"].map((day) =>
          entry(`2026-11-${day}T08:00:00Z`, 9),
        ),
        entry("2026-11-08T23:30:00Z", 0.255), // the last half hour of the week
        ...["02", "03", "04", "05"].map((day) =>
          entry(`2026-11-${day}T07:00:00Z`, 9.5, { userId: OTHER }),
        ),
        entry("2026-11-09T00:00:00Z", 8, { userId: OTHER }), // the next week
        // A timer that still runs has no hours yet.
        {
          ...entry("2026-11-06T20:00:00Z", 0, { userId: OTHER }),
          timeInterval: {
            start: "2026-11-06T20:00:00Z",
            end: null,
            duration: null,
          },
        },
      ],
    },
  });
  const run = (body: unknown, role?: "member") =>
    twin.call("/api/overtime/run", {
      method: "POST",
      body,
      ...(role && { role }),
    });

  assert.equal((await twin.call(result)).status, 404);
  assert.equal((await run({ weekStart: WEEK })).status, 202);
  const first = await eventually(
    () => twin.call(result),
    ({ status }) => status === 200,
  );
  assert.deepEqual(first.body, {
    weekStart: WEEK,
    users: [{ userId: OWNER, hours: 45.26, overtimeHours: 5.26 }],
  });
  // Another week has no result yet.
  assert.equal(
    (await twin.call("/api/overtime?weekStart=2026-11-09")).status,
    404,
  );

  // A rerun uses the limit that is saved now, and replaces the result. Most overtime comes first.
  const saved = await twin.clock.sendLifecycle("SETTINGS_UPDATED", {
    settings: [{ id: "weeklyLimitHours", name: "weeklyLimitHours", value: 37 }],
  });
  assert.ok(saved.ok, "SETTINGS_UPDATED answered " + saved.status);
  assert.equal((await run({ weekStart: WEEK })).status, 202);
  const second = await eventually(
    () => twin.call(result),
    ({ body }) => body.users.length === 2,
  );
  assert.deepEqual(second.body, {
    weekStart: WEEK,
    users: [
      { userId: OWNER, hours: 45.26, overtimeHours: 8.26 },
      { userId: OTHER, hours: 38, overtimeHours: 1 },
    ],
  });

  assert.equal((await run({})).status, 400);
  assert.equal((await run({ weekStart: "next week" })).status, 400);
  assert.equal((await run({ weekStart: WEEK }, "member")).status, 403);
  assert.equal((await twin.call(result, { role: "member" })).status, 403);
  assert.equal(
    (
      await twin.anonymous("/api/overtime/run", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ weekStart: WEEK }),
      })
    ).status,
    401,
  );
  assert.equal((await twin.anonymous(result)).status, 401);
});

// Clockify reads the bounds of an entry list on the clock of the user who installed the add-on.
test("the week has days in UTC, also when the add-on is installed from New York", async (t) => {
  const twin = await startTwin(t, {
    timeZone: "America/New_York",
    seed: {
      entries: [
        entry("2026-11-01T23:59:00Z", 16), // the day before the week
        entry("2026-11-02T00:00:00Z", 2), // the first instant. New York: Nov 1, 19:00
        ...["03", "04", "05", "06"].map((day) =>
          entry(`2026-11-${day}T14:00:00Z`, 9),
        ),
        entry("2026-11-08T23:59:00Z", 4), // the last minute
        entry("2026-11-09T00:00:00Z", 8), // the next week. New York: Nov 8, 19:00
      ],
    },
  });
  const started = await twin.call("/api/overtime/run", {
    method: "POST",
    body: { weekStart: WEEK },
  });
  assert.equal(started.status, 202);
  const { body } = await eventually(
    () => twin.call(result),
    ({ status }) => status === 200,
  );
  assert.deepEqual(body, {
    weekStart: WEEK,
    users: [{ userId: OWNER, hours: 42, overtimeHours: 2 }],
  });
});
