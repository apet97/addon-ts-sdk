import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { OTHER, entry, near } from "../grader/fixtures.mjs";
import { check, openTwin } from "../grader/twin.mjs";

const rows = [
  entry({ start: "2026-11-02T09:00:00Z", end: "2026-11-02T09:31:00Z" }),
  entry({ start: "2026-11-03T09:00:00Z", end: "2026-11-03T09:30:00Z" }),
  entry({ start: "2026-11-04T09:00:00Z", end: "2026-11-04T09:00:30Z" }),
  entry({ start: "2026-11-05T09:00:00Z", end: "2026-11-05T10:46:30Z" }),
  entry({ user: OTHER, start: "2026-11-02T12:00:00Z", hours: 1 }),
];
let twin;
before(async () => {
  twin = await openTwin({ seed: { entries: rows } });
  await twin.install();
});
after(() => twin?.close());

test("each entry rounds up to the next quarter hour", async () => {
  const { status, body } = await twin.call(
    "/api/rounded?start=2026-11-01&end=2026-11-30",
  );
  await check("read", () => {
    assert.equal(status, 200);
    assert.deepEqual(
      body.entries.map((row) => row.id),
      rows.slice(0, 4).map((row) => row.id),
    );
  });
  await check("time", () => {
    assert.deepEqual(
      body.entries.map((row) => row.roundedMinutes),
      [45, 30, 15, 120],
    );
    [31, 30, 0.5, 106.5].forEach((minutes, index) =>
      assert.ok(near(body.entries[index].minutes, minutes)),
    );
    assert.equal(body.totalRoundedMinutes, 210);
  });
});
