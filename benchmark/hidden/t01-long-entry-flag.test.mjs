import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { check, eventually, openTwin } from "../grader/twin.mjs";

let twin;
before(async () => {
  twin = await openTwin();
  await twin.install();
});
after(() => twin?.close());

const make = (start, end, description) =>
  twin.createEntry({ start, end, description, billable: false });

test("a 9-hour entry gets the [LONG] prefix", async () => {
  const { id } = await make(
    "2026-11-02T08:00:00Z",
    "2026-11-02T17:00:00Z",
    "Workshop",
  );
  await check("webhook", () =>
    eventually(() =>
      assert.equal(twin.entry(id).description, "[LONG] Workshop"),
    ),
  );
});

test("a 2-hour entry is left alone", async () => {
  const { id } = await make(
    "2026-11-03T08:00:00Z",
    "2026-11-03T10:00:00Z",
    "Short",
  );
  await twin.settle(800);
  await check("write", () => assert.equal(twin.entry(id).description, "Short"));
});

test("the prefix is never added twice", async () => {
  const { id } = await make(
    "2026-11-04T07:00:00Z",
    "2026-11-04T18:00:00Z",
    "[LONG] Already flagged",
  );
  await twin.settle(800);
  await check("write", () =>
    assert.equal(twin.entry(id).description, "[LONG] Already flagged"),
  );
});

test("an entry of exactly the threshold is flagged", async () => {
  const { id } = await make(
    "2026-11-05T08:00:00Z",
    "2026-11-05T16:00:00Z",
    "Eight",
  );
  await check("time", () =>
    eventually(() => assert.equal(twin.entry(id).description, "[LONG] Eight")),
  );
});

test("the thresholdHours setting moves the cut-off", async () => {
  await twin.settings([
    { id: "thresholdHours", name: "thresholdHours", value: 3 },
  ]);
  const { id } = await make(
    "2026-11-06T08:00:00Z",
    "2026-11-06T12:00:00Z",
    "Four hours",
  );
  await check("lifecycle", () =>
    eventually(() =>
      assert.equal(twin.entry(id).description, "[LONG] Four hours"),
    ),
  );
});
