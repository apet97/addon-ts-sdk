import assert from "node:assert/strict";
import { test } from "node:test";
import { createSqliteDatabase } from "@apet97/clockify-addon-sdk/stores/sqlite";
import { startLocalHost } from "create-clockify-addon";
import { addon } from "../src/generated/addon.js";
import { record } from "../src/lib/short.js";

test("the page shows 1,000 of 1,001 short entries and says how many there are", async (t) => {
  const db = createSqliteDatabase(":memory:");
  const host = await startLocalHost({ addon, db });
  t.after(async () => {
    await host.close();
    await db.close();
  });
  await host.install();
  const { workspaceId } = (await host.state()).identity;
  const start = Date.parse("2026-12-01T08:00:00Z");
  for (let index = 0; index <= 1_000; index++)
    await record(db, workspaceId, {
      id: `entry-${index}`,
      userId: "user",
      timeInterval: {
        start: new Date(start).toISOString(),
        end: new Date(start + 1_000).toISOString(),
      },
    });
  const page = await host.page("/components/review");
  assert.equal(page.status, 200);
  assert.match(page.html, /Shown: 1,000 of 1,001 rows\./);
  assert.equal(page.html.match(/<li[ >]/g)?.length, 1_000);
});
