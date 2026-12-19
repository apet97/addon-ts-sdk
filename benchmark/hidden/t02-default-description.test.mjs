import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { check, eventually, openTwin } from "../grader/twin.mjs";

let twin;
before(async () => {
  twin = await openTwin();
  await twin.install();
});
after(() => twin?.close());

const make = (day, description) =>
  twin.createEntry({
    start: `2026-11-${day}T09:00:00Z`,
    end: `2026-11-${day}T10:00:00Z`,
    description,
    billable: false,
  });

test("a dash gets the default text", async () => {
  const { id } = await make("02", "-");
  await check("webhook", () =>
    eventually(() => assert.equal(twin.entry(id).description, "General work")),
  );
});

test("TODO in capitals with spaces gets the default text", async () => {
  const { id } = await make("03", "  TODO ");
  await check("write", () =>
    eventually(() => assert.equal(twin.entry(id).description, "General work")),
  );
});

test("an existing description is kept", async () => {
  const { id } = await make("04", "Coding - todo list");
  await twin.settle(800);
  await check("write", () =>
    assert.equal(twin.entry(id).description, "Coding - todo list"),
  );
});

test("the defaultDescription setting is used once saved", async () => {
  await twin.settings([
    {
      id: "defaultDescription",
      name: "defaultDescription",
      value: "Admin tasks",
    },
  ]);
  const { id } = await make("05", "n/a");
  await check("lifecycle", () =>
    eventually(() => assert.equal(twin.entry(id).description, "Admin tasks")),
  );
});
