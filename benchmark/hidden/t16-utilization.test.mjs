import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { OTHER, OWNER, entry, near } from "../grader/fixtures.mjs";
import { check, openTwin } from "../grader/twin.mjs";

const entries = [
  entry({ start: "2026-11-02T08:00:00Z", hours: 10 }),
  entry({ start: "2026-11-03T08:00:00Z", hours: 3 }),
  entry({ user: OTHER, start: "2026-12-03T08:00:00Z", hours: 6 }),
];
let twin;
before(async () => {
  twin = await openTwin({ seed: { entries } });
  await twin.install();
});
after(() => twin?.close());

test("every active user is listed, including those without time", async () => {
  const { status, body } = await twin.call(
    "/api/utilization?start=2026-11-01&end=2026-11-30&capacityHours=40",
  );
  await check("read", () => {
    assert.equal(status, 200);
    assert.deepEqual(
      body.users.map((row) => [row.userId, row.name]),
      [
        [OWNER, "Mock User"],
        [OTHER, "Other User"],
      ],
    );
  });
  await check("read", () => {
    assert.ok(near(body.users[0].hours, 13));
    assert.ok(near(body.users[0].utilization, 32.5, 0.05));
    assert.ok(near(body.users[1].hours, 0));
    assert.ok(near(body.users[1].utilization, 0, 0.05));
  });
});
