import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { createSqliteDatabase } from "@apet97/clockify-addon-sdk/stores/sqlite";
import spec from "../addon.spec.json" with { type: "json" };
import handler from "../src/handlers/components.flagged.js";

// The rows go straight into the table: a thousand webhooks would take most of a minute.
test("the page lists the 1000 longest entries of the week and says that there are more", async () => {
  const db = createSqliteDatabase(":memory:");
  for (const { statements } of spec.migrations)
    for (const statement of statements) await db.run(sql(statement, []));
  const add = (index: number, seconds: number) =>
    db.run(
      sql(
        "INSERT INTO flagged_entries (workspace_id, entry_id, user_id, start_at, seconds) VALUES (?, ?, ?, ?, ?)",
        ["w1", `e${index}`, "u1", "2026-11-03T06:00:00Z", seconds],
      ),
    );
  const page = async () => {
    const { value } = (await handler({
      db,
      workspaceId: "w1",
      claims: {},
      parentOrigin: "https://app.clockify.me",
      settings: { thresholdHours: 10 },
      now: () => Date.parse("2026-11-04T12:00:00Z"),
    } as unknown as Parameters<typeof handler>[0])) as unknown as {
      value: { body: string };
    };
    return { ...value, rows: value.body.match(/<li[ >]/g)?.length };
  };
  for (let index = 0; index < 1000; index++) await add(index, 43200);
  const full = await page();
  assert.equal(full.rows, 1000);
  assert.doesNotMatch(full.body, /Only the 1000 longest/);
  await add(1000, 39600);
  const more = await page();
  assert.equal(more.rows, 1000);
  assert.match(more.body, /Only the 1000 longest/);
  assert.doesNotMatch(more.body, /11 h 0 min/);
  await db.close();
});
