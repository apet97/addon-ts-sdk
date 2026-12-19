import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { OTHER, entry } from "../grader/fixtures.mjs";
import { check, openTwin } from "../grader/twin.mjs";

const blank = ["02", "03", "04", "05", "06", "09"].map((day) =>
  entry({ start: `2026-11-${day}T09:00:00Z`, hours: 1 }),
);
const done = ["10", "11"].map((day) =>
  entry({ start: `2026-11-${day}T09:00:00Z`, hours: 1, description: "Done" }),
);
const outside = entry({ start: "2026-12-02T09:00:00Z", hours: 1 });
const other = entry({ user: OTHER, start: "2026-11-02T13:00:00Z", hours: 1 });
let twin;
before(async () => {
  twin = await openTwin({
    seed: { entries: [...blank, ...done, outside, other] },
  });
  await twin.install();
});
after(() => twin?.close());

test("every blank entry is filled despite 429 answers", async () => {
  twin.emulator.inject({ kind: "clockify-429", retryAfter: 1, remaining: 1 });
  twin.emulator.inject({
    kind: "clockify-429",
    operation: "timeEntries.update",
    retryAfter: 1,
    remaining: 2,
  });
  const { status, body } = await twin.call("/api/fill-descriptions", {
    method: "POST",
    body: { start: "2026-11-01", end: "2026-11-30", text: "Client work" },
  });
  await check("resilience", () => {
    assert.equal(status, 200);
    assert.deepEqual(body, { updated: 6 });
    for (const row of blank)
      assert.equal(twin.entry(row.id).description, "Client work");
  });
  await check("write", () => {
    for (const row of done)
      assert.equal(twin.entry(row.id).description, "Done");
    assert.equal(twin.entry(outside.id).description, "");
    assert.equal(twin.entry(other.id).description, "");
  });
});
