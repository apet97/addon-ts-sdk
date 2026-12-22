import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { createSqliteDatabase } from "@apet97/clockify-addon-sdk/stores/sqlite";
import spec from "../addon.spec.json" with { type: "json" };
import {
  flaggedThisWeek,
  isLong,
  remember,
  weekStart,
} from "../src/lib/flags.js";

const HOUR = 3_600_000;
const entry = (id: string, start: string, hours: number) => ({
  id,
  userId: "u1",
  timeInterval: {
    start,
    end: new Date(Date.parse(start) + hours * HOUR).toISOString(),
  },
});

test("an entry is long only when finished and longer than the threshold", () => {
  assert.equal(isLong(entry("a", "2026-12-14T08:00:00Z", 10), 10), false);
  assert.equal(isLong(entry("a", "2026-12-14T08:00:00Z", 10.01), 10), true);
  assert.equal(
    isLong(
      {
        id: "a",
        userId: "u1",
        timeInterval: { start: "2026-12-14T08:00:00Z" },
      },
      0.01,
    ),
    false,
  );
  // An admin who empties the field sets 0.
  assert.equal(isLong(entry("a", "2026-12-14T08:00:00Z", 26), 0), false);
  // 4.1 hours are 14,760 s, but the product of 4.1 and 3600 is slightly less in floating point.
  assert.equal(isLong(entry("a", "2026-12-14T08:00:00Z", 4.1), 4.1), false);
});

test("the page lists the flagged entries that start this week, Monday to Sunday in UTC", async () => {
  const db = createSqliteDatabase(":memory:");
  for (const { statements } of spec.migrations)
    for (const statement of statements) await db.run(sql(statement, []));
  const now = Date.parse("2026-12-16T12:00:00Z"); // a Wednesday
  assert.equal(weekStart(now).toISOString(), "2026-12-14T00:00:00.000Z");
  await remember(db, "w1", entry("sunday-before", "2026-12-13T23:00:00Z", 11));
  await remember(db, "w1", entry("monday", "2026-12-14T00:00:00Z", 11));
  await remember(db, "w1", entry("sunday", "2026-12-20T20:00:00Z", 12));
  await remember(db, "w1", entry("next-monday", "2026-12-21T00:00:00Z", 13));
  await remember(
    db,
    "w2",
    entry("other-workspace", "2026-12-15T08:00:00Z", 14),
  );
  // No webhook has named the person, so the page shows the user ID.
  assert.deepEqual(
    (await flaggedThisWeek(db, "w1", now)).map(({ entryId, person }) => [
      entryId,
      person,
    ]),
    [
      ["sunday", "u1"],
      ["monday", "u1"],
    ],
  );
  await db.close();
});
