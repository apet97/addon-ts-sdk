// What the page shows right after an entry changes, before the hourly reconcile could repair it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { webhookExamples } from "../src/generated/fixtures.js";
import { startTwin } from "./twin.js";

test("the page counts a new entry at once, and no longer after its deletion", async (t) => {
  const { clock } = await startTwin(t);
  const deliver = async (event: string) => {
    const example = webhookExamples.find((item) => item.event === event);
    assert.ok(example);
    const { status } = await clock.sendWebhook(event, {
      ...example.payload,
      id: "0000000000000000e0000001",
      userId: clock.userId,
      workspaceId: clock.workspaceId,
      timeInterval: {
        start: "2026-12-01T09:00:00Z",
        end: "2026-12-01T11:00:00Z",
        duration: "PT2H",
      },
    });
    assert.equal(status, 204);
  };
  const page = async () =>
    (await clock.sendComponent("/components/ledger")).text();
  await deliver("NEW_TIME_ENTRY");
  assert.match(await page(), / 1 finished entries, 2\.00 hours/);
  await deliver("TIME_ENTRY_DELETED");
  assert.match(await page(), / 0 finished entries, 0\.00 hours/);
});
