import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { createSqliteDatabase } from "@apet97/clockify-addon-sdk/stores/sqlite";
import spec from "../addon.spec.json" with { type: "json" };
import backfill from "../src/handlers/jobs.backfill.js";
import removed from "../src/handlers/lifecycle.deleted.js";
import entries from "../src/handlers/webhooks.entries.js";
import { forget, open } from "../src/lib/ledger.js";

/** The add-on's tables with one installed workspace, without the kit, which also deletes the rows of a removed one. */
async function ledger() {
  const db = createSqliteDatabase(":memory:");
  for (const { statements } of spec.migrations)
    for (const statement of statements) await db.run(sql(statement, []));
  await open(db, "w1", "Office", 0);
  const tables = (
    await db.run(sql("SELECT name FROM sqlite_schema WHERE type = 'table'", []))
  ).map((row) => String(row.name));
  /** The number of rows in each table that has some. */
  const rows = async () => {
    const counts: Record<string, number> = {};
    for (const table of tables) {
      const { length } = await db.run(sql(`SELECT * FROM ${table}`, []));
      if (length) counts[table] = length;
    }
    return counts;
  };
  return { db, rows };
}

const entry = (userId: string) => ({
  id: `e-${userId}`,
  userId,
  timeInterval: { start: "2026-11-02T09:00:00Z", end: "2026-11-02T10:00:00Z" },
});

/** A backfill of two people. `fence` runs before the rows of each person are written. */
const runBackfill = async (
  db: unknown,
  fence: (call: number) => Promise<void>,
) => {
  let calls = 0;
  return backfill({
    db,
    clockify: {
      users: { list: async () => [{ id: "u1" }, { id: "u2" }] },
      timeEntries: {
        listForUser: async ({ userId }: { userId: string }) => [entry(userId)],
      },
    },
    workspaceId: "w1",
    fence: () => fence(++calls),
  } as unknown as Parameters<typeof backfill>[0]);
};

test("an uninstall after a stopped backfill empties every table", async () => {
  const { db, rows } = await ledger();
  const stopped = new Error("The backfill stops at the second person.");
  await assert.rejects(
    runBackfill(db, async (call) => {
      if (call === 2) throw stopped;
    }),
    stopped,
  );
  assert.deepEqual(await rows(), {
    ledger_workspaces: 1,
    ledger_entries: 1,
    ledger_totals: 1,
    ledger_backfilled: 1,
  });
  await removed({ db, workspaceId: "w1" } as unknown as Parameters<
    typeof removed
  >[0]);
  assert.deepEqual(await rows(), {});
});

test("a backfill that an uninstall overtakes leaves no row", async () => {
  const { db, rows } = await ledger();
  await assert.rejects(
    runBackfill(db, async (call) => {
      if (call === 2) throw new Error("The add-on was removed.");
      await forget(db, "w1");
    }),
  );
  assert.deepEqual(await rows(), {});
});

test("a webhook that an uninstall overtakes leaves no row", async () => {
  const { db, rows } = await ledger();
  let reads = 0;
  await entries({
    db,
    clockify: {
      timeEntries: {
        get: async () => {
          if (++reads === 1) await forget(db, "w1");
          return entry("u1");
        },
      },
    },
    event: "NEW_TIME_ENTRY",
    receivedAt: Date.now(),
    now: Date.now,
    workspaceId: "w1",
    payload: { id: "e-u1", userId: "u1" },
  } as unknown as Parameters<typeof entries>[0]);
  assert.deepEqual(await rows(), {});
});
