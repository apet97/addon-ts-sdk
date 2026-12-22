import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { startTwin } from "./twin.js";

const SWEEP = "/api/billable-sweep";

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

test("a sweep marks entries billable, and its progress says how many", async (t) => {
  const twin = await startTwin(t);
  const entry = (
    await twin.user("POST", "/time-entries", {
      start: "2026-12-16T08:00:00Z",
      end: "2026-12-16T09:00:00Z",
      description: "Review",
      billable: false,
    })
  ).body;
  const started = await twin.call(SWEEP, {
    method: "POST",
    body: { from: "2026-12-16", to: "2026-12-16", userIds: [entry.userId] },
  });
  assert.equal(started.status, 202);
  let progress;
  do {
    await delay(20);
    progress = await twin.call(`${SWEEP}/${started.body.jobId}`);
    assert.equal(progress.status, 200);
  } while (progress.body.status === "running");
  assert.deepEqual(progress.body, { status: "done", changed: 1 });
  assert.equal(
    (await twin.user("GET", `/time-entries/${entry.id}`)).body.billable,
    true,
  );
});

test("a sweep does not start while Clockify does not tell the time zone of its days", async (t) => {
  const twin = await startTwin(t, { timeZone: "Asia/Tokyo" });
  const request = {
    method: "POST",
    body: { from: "2026-12-16", to: "2026-12-16", userIds: ["example"] },
  } as const;
  twin.clock.inject({
    kind: "server-error",
    operation: "users.getCurrentUser",
    remaining: 1,
  });
  assert.equal((await twin.call(SWEEP, request)).status, 503);
  assert.equal((await twin.call(SWEEP, request)).status, 202);
});

test("an unknown sweep, a member and a stranger are refused", async (t) => {
  const twin = await startTwin(t);
  const request = {
    method: "POST",
    body: { from: "2026-12-16", to: "2026-12-16", userIds: ["example"] },
  } as const;
  assert.equal((await twin.call(`${SWEEP}/example`)).status, 404);
  assert.equal(
    (await twin.call(SWEEP, { ...request, role: "member" })).status,
    403,
  );
  assert.equal(
    (await twin.call(`${SWEEP}/example`, { role: "member" })).status,
    403,
  );
  assert.equal((await twin.anonymous(SWEEP, { method: "POST" })).status, 401);
});

test("the dates are days in the time zone of the admin, and only entries of the chosen people change", async (t) => {
  // Tokyo is UTC+9 all year.
  const theirs = { userId: OTHER };
  const entries = [
    entry("2026-11-09T14:59:00Z", 1, theirs), // Tokyo: Nov 9, 23:59
    entry("2026-11-09T15:00:00Z", 1, theirs), // Nov 10, the first instant
    entry("2026-11-10T14:59:00Z", 1, theirs), // Nov 10, 23:59
    entry("2026-11-10T15:00:00Z", 1, theirs), // Nov 11, the first instant
    {
      ...entry("2026-11-10T09:00:00Z", 1, theirs), // a running timer
      timeInterval: {
        start: "2026-11-10T09:00:00Z",
        end: null,
        duration: null,
      },
    },
    entry("2026-11-10T03:00:00Z", 1), // the admin's own
  ];
  const twin = await startTwin(t, {
    timeZone: "Asia/Tokyo",
    seed: { entries },
  });
  const { body } = await twin.call(SWEEP, {
    method: "POST",
    body: { from: "2026-11-10", to: "2026-11-10", userIds: [OTHER] },
  });
  await twin.finished(body.jobId);
  assert.deepEqual((await twin.call(`${SWEEP}/${body.jobId}`)).body, {
    status: "done",
    changed: 3,
  });
  const billable = [];
  for (const { id } of entries)
    billable.push(
      (await twin.user("GET", "/time-entries/" + id)).body.billable,
    );
  assert.deepEqual(billable, [false, true, true, false, true, false]);
});
