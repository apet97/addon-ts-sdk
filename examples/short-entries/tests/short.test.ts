import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { createSqliteDatabase } from "@apet97/clockify-addon-sdk/stores/sqlite";
import spec from "../addon.spec.json" with { type: "json" };
import { record, shortEntries } from "../src/lib/short.js";

test("an entry as long as a minimum with a fraction is not short", async () => {
  const db = createSqliteDatabase(":memory:");
  for (const { statements } of spec.migrations)
    for (const statement of statements) await db.run(sql(statement, []));
  for (const [id, end] of [
    ["e1", "2026-12-14T08:08:17Z"],
    ["e2", "2026-12-14T08:08:18Z"],
  ] as const)
    await record(db, "w1", {
      id,
      userId: "u1",
      timeInterval: { start: "2026-12-14T08:00:00Z", end },
    });
  // 8.3 minutes are 8 min 18 s.
  const { entries } = await shortEntries(db, "w1", 8.3, 10);
  assert.deepEqual(
    entries.map(({ entryId }) => entryId),
    ["e1"],
  );
  await db.close();
});
