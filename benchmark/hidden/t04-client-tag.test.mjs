import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { check, eventually, openTwin } from "../grader/twin.mjs";

let twin;
before(async () => {
  twin = await openTwin();
  await twin.install();
});
after(() => twin?.close());

test("a new client gets a client tag", async () => {
  await twin.create("{ws}/clients", { name: "Acme" });
  await check("webhook", () =>
    eventually(() => assert.equal(twin.tags("client: Acme").length, 1)),
  );
});

test("an existing client tag is not duplicated", async () => {
  await twin.create("{ws}/tags", { name: "client: Beta" });
  await twin.create("{ws}/clients", { name: "Beta" });
  await twin.settle(1000);
  await check("write", () => assert.equal(twin.tags("client: Beta").length, 1));
});

test("other tags are untouched", async () => {
  await twin.create("{ws}/clients", { name: "Gamma" });
  await check("write", () =>
    eventually(() => {
      assert.equal(twin.tags("client: Gamma").length, 1);
      assert.equal(twin.tags("Mock Tag").length, 1);
    }),
  );
});
