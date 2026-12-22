import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { check, eventually, openTwin } from "../grader/twin.mjs";

let twin;
before(async () => {
  twin = await openTwin();
  await twin.install();
});
after(() => twin?.close());

// Clockify stores a run of spaces as one space and each no-break space as one more, so only this name keeps two (recorded).
const TWO_SPACES = "Client \u00a0Work";

const tag = (id) => twin.emulator.state.tags.find((row) => row.id === id);

test("a messy tag name is normalised", async () => {
  const { id } = await twin.create("{ws}/tags", { name: `  ${TWO_SPACES} ` });
  await check("webhook", () =>
    eventually(() => assert.equal(tag(id).name, "client work")),
  );
});

test("an upper-case name becomes lower case", async () => {
  const { id } = await twin.create("{ws}/tags", { name: "Billable" });
  await check("write", () =>
    eventually(() => assert.equal(tag(id).name, "billable")),
  );
});

test("a normal name is left alone", async () => {
  const { id } = await twin.create("{ws}/tags", { name: "design" });
  await twin.settle(800);
  await check("write", () => {
    assert.equal(tag(id).name, "design");
    assert.notEqual(tag(id).archived, true);
  });
});

test("a duplicate after normalising is archived, not renamed", async () => {
  await check("webhook", () =>
    eventually(() => assert.equal(twin.tags("client work").length, 1)),
  );
  const { id } = await twin.create("{ws}/tags", { name: ` ${TWO_SPACES}` });
  await check("write", () =>
    eventually(() => {
      assert.equal(tag(id).archived, true);
      // Clockify takes one of the two spaces away when the add-on sends the name with `archived`. The add-on must not rename
      // the duplicate beyond that.
      assert.equal(tag(id).name, "Client Work");
      assert.equal(twin.tags("client work").length, 1);
    }),
  );
});
