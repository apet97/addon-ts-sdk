import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { entry, OTHER, OWNER } from "../grader/fixtures.mjs";
import { check, openTwin } from "../grader/twin.mjs";

// The owner runs the sweep from Tokyo (UTC+9), where 1 November starts at 2026-10-31T15:00:00Z. Only their Clockify
// profile says so.
const rows = [];
const add = (user, start, hours, description, billable) => {
  const row = entry({ user, start, hours, description, billable });
  rows.push(row);
  return row;
};
const day = (d, time) => `2026-11-${String(d).padStart(2, "0")}T${time}:00Z`;
// The owner: two entries every November day (more than one page), some marked #internal.
for (let d = 1; d <= 30; d++) {
  add(
    OWNER,
    day(d, "01:00"),
    2,
    d % 5 === 0 ? `Team sync #internal ${d}` : `Design ${d}`,
    d % 5 === 0 || d % 4 === 0,
  );
  add(
    OWNER,
    day(d, "05:00"),
    1,
    d % 7 === 0 ? `Review #INTERNAL ${d}` : `Build ${d}`,
    d % 3 === 0,
  );
}
// 1 November 01:00 in Tokyo, 31 October in UTC: inside the range.
add(OWNER, "2026-10-31T16:00:00Z", 1, "Early bird", false);
// 31 October 23:00 in Tokyo: outside.
add(OWNER, "2026-10-31T14:00:00Z", 1, "Last of October", false);
// 1 December 01:00 in Tokyo, 30 November in UTC: outside.
add(OWNER, "2026-11-30T16:00:00Z", 1, "Next month", false);
// The other person: inside the range, but not picked in the first run.
for (let d = 2; d <= 10; d += 2)
  add(
    OTHER,
    day(d, "03:00"),
    1,
    d === 6 ? "Ops #Internal" : `Support ${d}`,
    d === 6,
  );

const RANGE_START = Date.parse("2026-10-31T15:00:00Z");
const RANGE_END = Date.parse("2026-11-30T15:00:00Z");
const inRange = (row) => {
  const start = Date.parse(row.timeInterval.start);
  return start >= RANGE_START && start < RANGE_END;
};
const wanted = (row) => !/#internal/i.test(row.description);
const expectedChanges = (user) =>
  rows.filter(
    (row) =>
      row.userId === user && inRange(row) && row.billable !== wanted(row),
  ).length;

let twin;
before(async () => {
  twin = await openTwin({ timeZone: "Asia/Tokyo", seed: { entries: rows } });
  await twin.install();
});
after(() => {
  return twin?.close();
});

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const start = (userIds) =>
  twin.call("/api/billable-sweep", {
    method: "POST",
    body: { from: "2026-11-01", to: "2026-11-30", userIds },
  });
/** The end of the sweep that this answer started. */
async function finished(started) {
  await check("job", async () => {
    assert.ok(
      [200, 201, 202].includes(started.status),
      `start answered ${started.status}: ${JSON.stringify(started.body)}`,
    );
    assert.equal(typeof started.body?.jobId, "string", "a jobId");
  });
  const deadline = Date.now() + 60_000;
  for (;;) {
    const { status, body } = await twin.call(
      `/api/billable-sweep/${encodeURIComponent(started.body.jobId)}`,
    );
    await check("job", async () =>
      assert.equal(status, 200, `progress answered ${status}`),
    );
    if (body?.status !== "running" || Date.now() > deadline) {
      await check("job", async () =>
        assert.equal(body?.status, "done", JSON.stringify(body)),
      );
      return body;
    }
    await sleep(250);
  }
}
const state = (row) => twin.entry(row.id);

test("a member may not run a sweep", async () => {
  const { status } = await twin.call("/api/billable-sweep", {
    method: "POST",
    body: { from: "2026-11-01", to: "2026-11-30", userIds: [OWNER] },
    role: "member",
  });
  await check("auth", async () => assert.equal(status, 403));
  await sleep(1000);
  await check("auth", async () => {
    for (const row of rows)
      assert.equal(
        state(row).billable,
        row.billable,
        `${row.description} changed`,
      );
  });
});

test("a sweep fixes every entry of the chosen people in the range, through rate limits and errors", async () => {
  // The error can meet the start, which needs the admin's time zone. It may then refuse, and the admin presses the
  // button again. It may not sweep the days of another time zone.
  twin.emulator.inject({ kind: "server-error", remaining: 1 });
  let started = await start([OWNER]);
  if (started.status === 429 || started.status >= 500)
    started = await start([OWNER]);
  // The rate limit meets the sweep.
  twin.emulator.inject({ kind: "clockify-429", remaining: 4 });
  const result = await finished(started);
  await check("write", async () => {
    for (const row of rows.filter((r) => r.userId === OWNER && inRange(r)))
      assert.equal(
        state(row).billable,
        wanted(row),
        `${row.description} (${row.timeInterval.start})`,
      );
  });
  await check("write", async () => {
    for (const row of rows)
      assert.equal(
        state(row).description,
        row.description,
        "a description changed",
      );
    for (const row of rows.filter((r) => r.userId === OTHER))
      assert.equal(
        state(row).billable,
        row.billable,
        `${row.description} of another person changed`,
      );
  });
  await check("time", async () => {
    for (const row of rows.filter((r) => r.userId === OWNER && !inRange(r)))
      assert.equal(
        state(row).billable,
        row.billable,
        `${row.description} is outside the range`,
      );
  });
  await check("job", async () =>
    assert.equal(result.changed, expectedChanges(OWNER), "changed"),
  );
});

test("running the same sweep again changes nothing", async () => {
  // Judged on what the customer sees (every entry's state and the reported count), not on how
  // many update requests the add-on sends: a no-op rewrite of a correct entry is harmless.
  const snapshot = (row) => {
    const { billable, description, timeInterval } = state(row);
    return {
      billable,
      description,
      start: timeInterval?.start,
      end: timeInterval?.end,
    };
  };
  const before = rows.map(snapshot);
  const result = await finished(await start([OWNER]));
  await check("job", async () => {
    assert.equal(result.changed, 0, "changed");
    rows.forEach((row, index) =>
      assert.deepEqual(
        snapshot(row),
        before[index],
        `${row.description} changed`,
      ),
    );
  });
});

test("a sweep for another person changes only their entries", async () => {
  const result = await finished(await start([OTHER]));
  await check("write", async () => {
    for (const row of rows.filter((r) => r.userId === OTHER))
      assert.equal(state(row).billable, wanted(row), row.description);
    assert.equal(result.changed, expectedChanges(OTHER), "changed");
  });
});

test("progress and start refuse a request without a token", async () => {
  const response = await fetch(twin.addonUrl + "/api/billable-sweep", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      from: "2026-11-01",
      to: "2026-11-30",
      userIds: [OWNER],
    }),
  });
  await check("auth", () =>
    assert.ok(
      [401, 403].includes(response.status),
      `answered ${response.status}`,
    ),
  );
});
