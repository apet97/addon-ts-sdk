import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { check, openTwin } from "../grader/twin.mjs";

let twin;
let old;
before(async () => {
  twin = await openTwin();
  await twin.install();
  old = await twin.create("{ws}/tags", { name: "Old campaign" });
});
after(() => twin?.close());

const archived = (id) =>
  twin.emulator.state.tags.find((row) => row.id === id)?.archived === true;

test("a member is refused and nothing changes", async () => {
  const { status } = await twin.call("/api/archive-tag", {
    method: "POST",
    body: { name: "Old campaign" },
    role: "member",
  });
  await check("auth", () => {
    assert.equal(status, 403);
    assert.equal(archived(old.id), false);
  });
});

test("an owner archives the tag", async () => {
  const { status, body } = await twin.call("/api/archive-tag", {
    method: "POST",
    body: { name: "Old campaign" },
  });
  await check("write", () => {
    assert.equal(status, 200);
    assert.deepEqual(body, { archived: true, tagId: old.id });
    assert.equal(archived(old.id), true);
  });
});

test("an admin may use it too, and an unknown tag is 404", async () => {
  const { status } = await twin.call("/api/archive-tag", {
    method: "POST",
    body: { name: "No such tag" },
    role: "admin",
  });
  await check("auth", () => assert.equal(status, 404));
});

test("a request without a token is refused", async () => {
  const response = await fetch(twin.addonUrl + "/api/archive-tag", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Mock Tag" }),
  });
  await check("auth", () =>
    assert.ok(
      [401, 403].includes(response.status),
      `answered ${response.status}`,
    ),
  );
});
