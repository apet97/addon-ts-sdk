import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { check, openTwin } from "../grader/twin.mjs";

let twin;
before(async () => {
  twin = await openTwin();
  await twin.install();
});
after(() => twin?.close());

const texts = async () => {
  const { status, body } = await twin.call("/api/notes");
  assert.equal(status, 200);
  return body.notes.map((note) => note.text);
};

test("notes are saved and listed oldest first", async () => {
  const first = await twin.call("/api/notes", {
    method: "POST",
    body: { text: "first" },
  });
  await twin.call("/api/notes", { method: "POST", body: { text: "second" } });
  await check("write", () => {
    assert.equal(first.status, 201);
    assert.equal(first.body.text, "first");
    assert.equal(typeof first.body.id, "string");
  });
  await check("read", async () =>
    assert.deepEqual(await texts(), ["first", "second"]),
  );
});

test("an empty note is refused", async () => {
  const { status } = await twin.call("/api/notes", {
    method: "POST",
    body: { text: "" },
  });
  await check("read", () => assert.equal(status, 400));
});

test("uninstalling deletes the notes", async () => {
  await twin.uninstall();
  await twin.install();
  await check("lifecycle", async () => assert.deepEqual(await texts(), []));
});
