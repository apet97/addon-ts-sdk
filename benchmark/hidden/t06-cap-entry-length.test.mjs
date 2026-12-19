import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { check, eventually, openTwin } from "../grader/twin.mjs";

let twin;
before(async () => {
  twin = await openTwin();
  await twin.install();
});
after(() => twin?.close());

const endOf = (id) => Date.parse(twin.entry(id).timeInterval.end);

test("a 20-hour entry is cut to 12 hours", async () => {
  const { id } = await twin.createEntry({
    start: "2026-11-02T06:00:00Z",
    end: "2026-11-03T02:00:00Z",
    description: "Forgot timer",
    billable: true,
  });
  await check("time", () =>
    eventually(() =>
      assert.equal(endOf(id), Date.parse("2026-11-02T18:00:00Z")),
    ),
  );
  await check("write", () => {
    const row = twin.entry(id);
    assert.equal(
      Date.parse(row.timeInterval.start),
      Date.parse("2026-11-02T06:00:00Z"),
    );
    assert.equal(row.description, "Forgot timer");
    assert.equal(row.billable, true);
  });
});

test("an entry within the maximum is unchanged", async () => {
  const { id } = await twin.createEntry({
    start: "2026-11-04T08:00:00Z",
    end: "2026-11-04T13:00:00Z",
    description: "Normal",
  });
  await twin.settle(800);
  await check("write", () =>
    assert.equal(endOf(id), Date.parse("2026-11-04T13:00:00Z")),
  );
});

test("the maxHours setting changes the cap", async () => {
  await twin.settings([{ id: "maxHours", name: "maxHours", value: 4 }]);
  const { id } = await twin.createEntry({
    start: "2026-11-05T08:00:00Z",
    end: "2026-11-05T13:00:00Z",
    description: "Five",
  });
  await check("lifecycle", () =>
    eventually(() =>
      assert.equal(endOf(id), Date.parse("2026-11-05T12:00:00Z")),
    ),
  );
});
