import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { check, eventually, openTwin } from "../grader/twin.mjs";

let twin;
before(async () => {
  twin = await openTwin();
  await twin.install();
});
after(() => twin?.close());

const make = (day, description, billable) =>
  twin.createEntry({
    start: `2026-11-${day}T09:00:00Z`,
    end: `2026-11-${day}T10:00:00Z`,
    description,
    billable,
  });

test("#internal makes an entry non-billable", async () => {
  const { id } = await make("02", "Planning #internal", true);
  await check("webhook", () =>
    eventually(() => assert.equal(twin.entry(id).billable, false)),
  );
  await check("write", () =>
    assert.equal(twin.entry(id).description, "Planning #internal"),
  );
});

test("#BILLABLE in any case makes an entry billable", async () => {
  const { id } = await make("03", "Fix bug #BILLABLE", false);
  await check("write", () =>
    eventually(() => assert.equal(twin.entry(id).billable, true)),
  );
});

test("entries without a hashtag keep their flag", async () => {
  const yes = await make("04", "Lunch with client", true);
  const no = await make("05", "Reading", false);
  await twin.settle(800);
  await check("write", () => {
    assert.equal(twin.entry(yes.id).billable, true);
    assert.equal(twin.entry(no.id).billable, false);
  });
});
