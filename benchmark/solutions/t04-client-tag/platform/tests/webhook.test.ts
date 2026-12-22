import assert from "node:assert/strict";
import { test } from "node:test";
import { startTwin } from "./harness.js";

test("a new client gets one tag with its name", async (t) => {
  const twin = await startTwin(t);
  const named = async (name: string) =>
    ((await twin.user("GET", "/tags")).body as { name: string }[]).filter(
      (tag) => tag.name === name,
    ).length;

  await twin.user("POST", "/clients", { name: "Acme" });
  assert.equal(await named("client: Acme"), 1);

  await twin.user("POST", "/tags", { name: "client: Beta" });
  await twin.user("POST", "/clients", { name: "Beta" });
  assert.equal(await named("client: Beta"), 1);
  assert.equal(await named("client: Acme"), 1);
  // Clockify refuses a second tag with a name, so only the requests show that the add-on does not try.
  const created = twin.clock.requests.filter(
    ({ method, path }) => method === "POST" && path.endsWith("/tags"),
  );
  assert.equal(created.length, 2); // Acme's tag by the add-on, Beta's by the person
});
