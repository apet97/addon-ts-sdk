import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { startTwin } from "./twin.js";

const SWEEP = "/api/billable-sweep";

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

test("a sweep does not start on the days of a guessed time zone", async (t) => {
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
  const refused = await twin.call(SWEEP, request);
  assert.equal(refused.status, 503);
  assert.equal(
    refused.body.message,
    "Clockify did not answer. Start the sweep again.",
  );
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
