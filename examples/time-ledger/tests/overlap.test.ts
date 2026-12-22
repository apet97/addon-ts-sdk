import assert from "node:assert/strict";
import { test } from "node:test";
import { ClockifyApiError } from "@apet97/clockify115-sdk";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { createSqliteDatabase } from "@apet97/clockify-addon-sdk/stores/sqlite";
import spec from "../addon.spec.json" with { type: "json" };
import handler from "../src/handlers/webhooks.entries.js";

/** Clockify's recorded answer for an entry that was deleted. */
const gone = () =>
  new ClockifyApiError({
    statusCode: 400,
    body: { code: 501, message: "TIMEENTRY doesn't belong to Workspace" },
  });

/**
 * One entry and the add-on's handler. `during` runs while the add-on holds the answer of its first read, as another
 * delivery that Clockify sends at the same time does. The emulator cannot hold a read, so the test calls the handler.
 */
async function office() {
  const db = createSqliteDatabase(":memory:");
  for (const { statements } of spec.migrations)
    for (const statement of statements) await db.run(sql(statement, []));
  await db.run(sql("INSERT INTO ledger_totals VALUES ('w1', 0, 0)", []));
  const entry = {
    id: "e1",
    userId: "u1",
    projectId: null,
    tagIds: [] as string[],
    timeInterval: {
      start: "2026-11-02T09:00:00Z",
      end: "2026-11-02T09:03:00Z",
    },
  };
  let exists = true;
  const deliver = async (event: string, during?: () => Promise<void>) => {
    let reads = 0;
    const get = async () => {
      const answer = exists && structuredClone(entry);
      if (++reads === 1) await during?.();
      if (!answer) throw gone();
      return answer;
    };
    await handler({
      db,
      clockify: { timeEntries: { get } },
      event,
      workspaceId: "w1",
      payload: { id: "e1", userId: "u1" },
    } as unknown as Parameters<typeof handler>[0]);
  };
  return {
    deliver,
    set exists(value: boolean) {
      exists = value;
    },
    rows: async () =>
      (await db.run(sql("SELECT entry_id FROM ledger_entries", []))).length,
  };
}

test("an update that overlaps the deletion of its entry does not bring the entry back", async () => {
  const at = await office();
  await at.deliver("TIME_ENTRY_UPDATED", async () => {
    at.exists = false;
    await at.deliver("TIME_ENTRY_DELETED");
    assert.equal(await at.rows(), 0);
  });
  assert.equal(await at.rows(), 0);
});

test("a deletion that overlaps the restoring of its entry does not take the entry out", async () => {
  const at = await office();
  at.exists = false;
  await at.deliver("TIME_ENTRY_DELETED", async () => {
    at.exists = true;
    await at.deliver("TIME_ENTRY_RESTORED");
    assert.equal(await at.rows(), 1);
  });
  assert.equal(await at.rows(), 1);
});
