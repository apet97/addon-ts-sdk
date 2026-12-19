import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { OTHER, OWNER, entry, near } from "../grader/fixtures.mjs";
import { check, eventually, openTwin } from "../grader/twin.mjs";

const entries = [
  ...["02", "03", "04", "05", "06"].map((day) =>
    entry({ start: `2026-11-${day}T08:00:00Z`, hours: 9 }),
  ),
  ...["02", "03", "04", "05"].map((day) =>
    entry({ user: OTHER, start: `2026-11-${day}T07:00:00Z`, hours: 9.5 }),
  ),
  entry({ start: "2026-11-09T08:00:00Z", hours: 8 }),
];
let twin;
before(async () => {
  twin = await openTwin({ seed: { entries } });
  await twin.install();
});
after(() => twin?.close());

const result = () => twin.call("/api/overtime?weekStart=2026-11-02");
const run = async () => {
  const { status } = await twin.call("/api/overtime/run", {
    method: "POST",
    body: { weekStart: "2026-11-02" },
  });
  assert.ok([200, 202].includes(status), `run answered ${status}`);
};

test("no result before a run", async () => {
  await check("job", async () => assert.equal((await result()).status, 404));
});

test("a run keeps users above 40 hours", async () => {
  await check("job", run);
  await check("job", () =>
    eventually(async () => {
      const { status, body } = await result();
      assert.equal(status, 200);
      assert.equal(body.weekStart, "2026-11-02");
      assert.deepEqual(
        body.users.map((row) => row.userId),
        [OWNER],
      );
      assert.ok(near(body.users[0].hours, 45));
      assert.ok(near(body.users[0].overtimeHours, 5));
    }, 10_000),
  );
});

test("a rerun uses the saved weekly limit", async () => {
  await twin.settings([
    { id: "weeklyLimitHours", name: "weeklyLimitHours", value: 37 },
  ]);
  await check("job", run);
  await check("lifecycle", () =>
    eventually(async () => {
      const { body } = await result();
      assert.deepEqual(
        body.users.map((row) => row.userId),
        [OWNER, OTHER],
      );
      assert.ok(near(body.users[0].overtimeHours, 8));
      assert.ok(near(body.users[1].overtimeHours, 1));
    }, 10_000),
  );
});
