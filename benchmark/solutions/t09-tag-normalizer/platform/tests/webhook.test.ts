import assert from "node:assert/strict";
import { test } from "node:test";
import { startTwin } from "./harness.js";

test("a new tag gets its normal name, and a duplicate is archived", async (t) => {
  const twin = await startTwin(t);
  const create = async (name: string) =>
    (await twin.user("POST", "/tags", { name })).body.id as string;
  const tag = async (id: string) =>
    (await twin.user("GET", "/tags/" + id)).body as {
      name: string;
      archived: boolean;
    };

  const messy = await create("  Client   Work ");
  assert.deepEqual(await tag(messy), {
    ...(await tag(messy)),
    name: "client work",
    archived: false,
  });

  const upper = await create("Billable");
  assert.equal((await tag(upper)).name, "billable");

  const normal = await create("design");
  assert.equal((await tag(normal)).name, "design");
  assert.equal((await tag(normal)).archived, false);

  // Clockify stores a name trimmed, so the duplicate keeps the two spaces inside it.
  const duplicate = await create(" Client  Work");
  assert.equal((await tag(duplicate)).name, "Client  Work");
  assert.equal((await tag(duplicate)).archived, true);
  assert.equal((await tag(messy)).archived, false);

  // Clockify lists the tags by name, so the add-on finds this one only at the end of the list.
  const last = await create("Zero  Rated");
  assert.equal((await tag(last)).name, "zero rated");
});
