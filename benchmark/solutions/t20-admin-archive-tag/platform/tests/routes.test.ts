import assert from "node:assert/strict";
import { test } from "node:test";
import { startTwin } from "./twin.js";

test("an admin archives a tag by its name", async (t) => {
  const twin = await startTwin(t);
  const tag = (await twin.user("POST", "/tags", { name: "Example" })).body;
  const { status, body } = await twin.call("/api/archive-tag", {
    method: "POST",
    body: { name: "Example" },
  });
  assert.equal(status, 200);
  assert.deepEqual(body, { archived: true, tagId: tag.id });
  assert.equal((await twin.user("GET", `/tags/${tag.id}`)).body.archived, true);
});

test("a name without a tag, a member and a stranger are refused", async (t) => {
  const twin = await startTwin(t);
  const request = { method: "POST", body: { name: "Example" } } as const;
  assert.equal((await twin.call("/api/archive-tag", request)).status, 404);
  assert.equal(
    (await twin.call("/api/archive-tag", { ...request, role: "member" }))
      .status,
    403,
  );
  assert.equal(
    (await twin.anonymous("/api/archive-tag", { method: "POST" })).status,
    401,
  );
});
