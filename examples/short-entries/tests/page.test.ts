import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { createSqliteDatabase } from "@apet97/clockify-addon-sdk/stores/sqlite";
import spec from "../addon.spec.json" with { type: "json" };
import handler from "../src/handlers/components.review.js";

// The rows go straight into the table: a thousand webhooks would take most of a minute.
test("the page lists the 1000 shortest entries and says that there are more", async () => {
  const db = createSqliteDatabase(":memory:");
  for (const { statements } of spec.migrations)
    for (const statement of statements) await db.run(sql(statement, []));
  const add = (index: number, seconds: number) =>
    db.run(
      sql(
        "INSERT INTO entry_lengths (workspace_id, entry_id, user_id, seconds) VALUES (?, ?, ?, ?)",
        ["w1", `e${index}`, "u1", seconds],
      ),
    );
  const page = async () => {
    const { value } = (await handler({
      db,
      workspaceId: "w1",
      claims: {},
      parentOrigin: "https://app.clockify.me",
      settings: { minimumMinutes: 5 },
      clockify: { workspaces: { get: async () => ({ name: "Office" }) } },
    } as unknown as Parameters<typeof handler>[0])) as unknown as {
      value: { body: string };
    };
    return { ...value, rows: value.body.match(/<li[ >]/g)?.length };
  };
  for (let index = 0; index < 1000; index++) await add(index, 60);
  const full = await page();
  assert.equal(full.rows, 1000);
  assert.doesNotMatch(full.body, /Only the 1000 shortest/);
  await add(1000, 120);
  const more = await page();
  assert.equal(more.rows, 1000);
  assert.match(more.body, /Only the 1000 shortest/);
  assert.doesNotMatch(more.body, /2 min 0 s/);
  await db.close();
});
