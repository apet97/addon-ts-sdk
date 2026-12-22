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

  // Clockify stores a run of spaces as one space and each no-break space as one more, so this name keeps two spaces.
  const messy = await create("  Client \u00a0Work ");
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

  const duplicate = await create(" Client \u00a0Work");
  // Clockify takes one of the two spaces away when the add-on sends the name with `archived`.
  assert.equal((await tag(duplicate)).name, "Client Work");
  assert.equal((await tag(duplicate)).archived, true);
  assert.equal((await tag(messy)).archived, false);

  // Clockify lists the tags by name, so the add-on finds this one only at the end of the list.
  const last = await create("Zero \u00a0Rated");
  assert.equal((await tag(last)).name, "zero rated");
});
