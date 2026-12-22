import assert from "node:assert/strict";
import { test } from "node:test";
import { createSqliteDatabase } from "@apet97/clockify-addon-sdk/stores/sqlite";
import { findChrome, startLocalHost } from "create-clockify-addon";
import { addon } from "../src/generated/addon.js";

const CSV = [
  "user,start,end,description",
  "mock@example.com,2026-12-01T08:00:00Z,2026-12-01T09:00:00Z,Good row",
  "nobody@example.com,2026-12-01T08:00:00Z,2026-12-01T09:00:00Z,Bad row",
].join("\n");

test("a person previews a file, sees each row on the same page and starts the import", async (t) => {
  if (!findChrome()) {
    t.skip("Chrome or Chromium is not installed; set CHROME_PATH.");
    return;
  }
  const db = createSqliteDatabase(":memory:");
  const host = await startLocalHost({ addon, db });
  t.after(async () => {
    await host.close();
    await db.close();
  });
  await host.install();
  const shot = await host.screenshot("/components/import", {
    waitFor: "document.querySelector('[data-notice]')",
    async act(page) {
      const choose = (text: string) =>
        page.evaluate(
          `(() => { const chosen = new DataTransfer(); chosen.items.add(new File([${JSON.stringify(text)}], "time.csv")); document.querySelector("#preview-csv").files = chosen.files; })()`,
        );
      // A refusal keeps the file.
      await choose("no header");
      await page.click("#preview button");
      await page.waitFor(
        "document.querySelector('#preview-csv-error').textContent",
      );
      assert.equal(
        await page.evaluate(
          "document.querySelector('#preview-csv').files[0].name",
        ),
        "time.csv",
      );
      await choose(CSV);
      await page.click("#preview button");
      await page.waitFor(
        "document.querySelector('[data-notice]').textContent.includes('1 rows can be imported')",
      );
      const previewed = await page.text();
      await page.click("form[action='/actions/start'] button");
      await page.waitFor(
        "document.querySelector('[data-notice]').textContent.includes('Started.')",
      );
      return { previewed, started: await page.text() };
    },
  });
  assert.match(shot.acted.previewed, /Rows of the newest file/);
  assert.match(shot.acted.previewed, /2\s+waiting/);
  assert.match(shot.acted.previewed, /3\s+not valid/);
  assert.doesNotMatch(shot.acted.previewed, /Open the page again/);
  assert.doesNotMatch(shot.acted.started, /Press Start to import/);
  assert.deepEqual(shot.outside, []);
});
