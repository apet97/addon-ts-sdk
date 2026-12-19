import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { OTHER, OWNER } from "../grader/fixtures.mjs";
import { check, eventually, openTwin } from "../grader/twin.mjs";

let twin;
before(async () => {
  twin = await openTwin();
  await twin.install();
});
after(() => twin?.close());

const counts = async () => {
  const { status, body } = await twin.call("/api/entry-counts");
  assert.equal(status, 200);
  return body.counts;
};
let first;

test("created entries are counted per user", async () => {
  first = await twin.createEntry({
    start: "2026-11-02T09:00:00Z",
    end: "2026-11-02T10:00:00Z",
    description: "a",
  });
  await twin.createEntry({
    start: "2026-11-03T09:00:00Z",
    end: "2026-11-03T10:00:00Z",
    description: "b",
  });
  await twin.createEntry(
    {
      start: "2026-11-04T09:00:00Z",
      end: "2026-11-04T10:00:00Z",
      description: "c",
    },
    OTHER,
  );
  await check("webhook", () =>
    eventually(async () =>
      assert.deepEqual(await counts(), { [OWNER]: 2, [OTHER]: 1 }),
    ),
  );
});

test("a repeated delivery is counted once", async () => {
  await twin.replay("NEW_TIME_ENTRY");
  await twin.settle(800);
  await check("webhook", async () =>
    assert.deepEqual(await counts(), { [OWNER]: 2, [OTHER]: 1 }),
  );
});

test("a deleted entry lowers the count", async () => {
  const { status } = await twin.user("DELETE", `{ws}/time-entries/${first.id}`);
  assert.equal(status, 204, "[harness] delete refused");
  await check("webhook", () =>
    eventually(async () =>
      assert.deepEqual(await counts(), { [OWNER]: 1, [OTHER]: 1 }),
    ),
  );
});

test("the view refuses a request without a token", async () => {
  const response = await fetch(twin.addonUrl + "/api/entry-counts");
  await check("auth", () =>
    assert.ok(
      [401, 403].includes(response.status),
      `answered ${response.status}`,
    ),
  );
});
