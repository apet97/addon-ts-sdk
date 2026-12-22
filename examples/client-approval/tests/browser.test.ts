import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { createSqliteDatabase } from "@apet97/clockify-addon-sdk/stores/sqlite";
import { findChrome, startLocalHost } from "create-clockify-addon";
import manifest from "../manifest.json" with { type: "json" };
import { addon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";
import { lab } from "./lab.js";

test("the approver sees the answer, and the link that worked once shows no form", async (t) => {
  if (!findChrome()) {
    t.skip("Chrome or Chromium is not installed; set CHROME_PATH.");
    return;
  }
  const it = await lab(t, "sqlite", { without: ["beta", "internal"] });
  await it.deliver();
  const [link = ""] = (await it.links()).values();
  // Chrome reaches only this machine, so this server stands at the public address of the add-on.
  const front = createServer((request, response) => {
    void (async () => {
      const {
        origin,
        "content-type": type,
        "x-addon-link": credential,
      } = request.headers;
      const chunks = await request.toArray();
      const answer = await fetch(it.server.url + request.url, {
        method: request.method,
        headers: {
          ...(origin && { origin: manifest.baseUrl }),
          ...(type && { "content-type": type }),
          ...(typeof credential === "string" && { "x-addon-link": credential }),
        },
        ...(chunks.length && { body: Buffer.concat(chunks) }),
      });
      response.writeHead(answer.status, Object.fromEntries(answer.headers));
      response.end(await answer.text());
    })();
  });
  await new Promise<void>((done) => front.listen(0, "127.0.0.1", done));
  t.after(() => front.close());
  const { port } = front.address() as AddressInfo;
  // The host only gives the browser.
  const db = createSqliteDatabase(":memory:");
  const host = await startLocalHost({
    addon,
    db,
    codec: tokenCodec(Buffer.alloc(32, 1).toString("base64")),
  });
  t.after(async () => {
    await host.close();
    await db.close();
  });
  await host.install();
  await host.screenshot("/components/reviews", {
    async act(page) {
      await page.goto(
        link.replace(manifest.baseUrl, `http://127.0.0.1:${port}`),
      );
      await page.waitFor("document.querySelector('#decision')");
      await page.click("#decision-decision-0");
      await page.click("#decision button[type=submit]");
      await page.waitFor("!document.querySelector('#decision')");
      const text = await page.text();
      assert.match(text, /Total: 5:00/);
      assert.match(
        text,
        /You approved the timesheet\. You can close this page\./,
      );
      assert.doesNotMatch(text, /Open the page again|could not show/);
    },
  });
});
