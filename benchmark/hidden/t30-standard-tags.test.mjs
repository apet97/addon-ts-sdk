import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { check, eventually, openTwin } from "../grader/twin.mjs";

// 120 unrelated tags first, so the ones that matter sit on later pages.
const tags = Array.from({ length: 120 }, (_, i) => ({
  id: "5eedc" + String(i + 1).padStart(19, "0"),
  name: `Client ${String(i + 1).padStart(3, "0")}`,
  archived: false,
}));
tags.push(
  { id: "5eedc9000000000000000001", name: "overtime", archived: false },
  { id: "5eedc9000000000000000002", name: "Travel", archived: true },
  { id: "5eedc9000000000000000003", name: "ON-CALL", archived: false },
);
let SEEDED; // the seeded tags plus the twin's own fixture tag

let twin;
before(async () => {
  twin = await openTwin({ seed: { tags } });
  SEEDED = twin.tags().length;
});
after(() => {
  return twin?.close();
});

/** How long an admin waits for the tags after the installation. */
const SETUP_MS = 20_000;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const normal = (name) => name.trim().toLowerCase();
const named = (name) =>
  twin.tags().filter((tag) => normal(tag.name) === normal(name));
async function settled(predicate, ms = 8000) {
  const deadline = Date.now() + ms;
  while (!predicate() && Date.now() < deadline) await sleep(150);
}
function exactlyOne(name, { exact } = {}) {
  const found = named(name);
  assert.equal(
    found.length,
    1,
    `tags named like "${name}": ${JSON.stringify(found.map((t) => t.name))}`,
  );
  assert.equal(found[0].archived, false, `"${name}" is archived`);
  if (exact) assert.equal(found[0].name, exact);
  return found[0];
}
const extra = (value) => [{ id: "extra-tags", name: "Extra tags", value }];

test("installing sets up the standard tags, reusing what is there", async () => {
  await check("lifecycle", () => twin.install());
  // An add-on can set the tags up after it has answered, so look as often as an admin would reload the page.
  await eventually(
    () =>
      check("write", async () => {
        for (const name of ["Billable-Review", "Overtime", "On-call", "Travel"])
          exactlyOne(name);
      }),
    SETUP_MS,
  );
  await check("write", async () => {
    exactlyOne("Billable-Review", { exact: "Billable-Review" });
    assert.equal(
      exactlyOne("Overtime").id,
      "5eedc9000000000000000001",
      "the existing overtime tag",
    );
    assert.equal(
      exactlyOne("Travel").id,
      "5eedc9000000000000000002",
      "the archived Travel tag",
    );
    assert.equal(
      exactlyOne("On-call").id,
      "5eedc9000000000000000003",
      "the existing ON-CALL tag",
    );
    assert.equal(twin.tags().length, SEEDED + 1, "only Billable-Review is new");
  });
});

test("saving the settings adds the extra tags, even when Clockify rate-limits", async () => {
  twin.emulator.inject({
    kind: "clockify-429",
    remaining: 2,
    operation: "tags.create",
  });
  await check("lifecycle", () =>
    twin.settings(extra("Client Visit,  travel , Training")),
  );
  await settled(
    () => named("Client Visit").length > 0 && named("Training").length > 0,
  );
  await check("resilience", async () => {
    assert.ok(named("Client Visit").length > 0, "Client Visit was not created");
    assert.ok(named("Training").length > 0, "Training was not created");
  });
  await check("write", async () => {
    exactlyOne("Client Visit", { exact: "Client Visit" });
    exactlyOne("Training", { exact: "Training" });
    exactlyOne("Travel");
    assert.equal(twin.tags().length, SEEDED + 3);
  });
});

test("the same settings event twice creates no duplicates", async () => {
  await Promise.all([
    twin.settings(extra("Client Visit, Training, Workshop")),
    twin.settings(extra("Client Visit, Training, Workshop")),
  ]);
  await settled(() => named("Workshop").length > 0);
  await sleep(500);
  await check("write", async () => {
    for (const name of [
      "Billable-Review",
      "Overtime",
      "On-call",
      "Travel",
      "Client Visit",
      "Training",
      "Workshop",
    ])
      exactlyOne(name);
    assert.equal(twin.tags().length, SEEDED + 4);
  });
});

test("removing a name or uninstalling deletes nothing, and reinstalling creates no duplicates", async () => {
  await twin.settings(extra(""));
  await sleep(500);
  await check("write", async () =>
    assert.equal(twin.tags().length, SEEDED + 4, "after a name was removed"),
  );
  await check("lifecycle", () => twin.uninstall());
  await sleep(500);
  await check("lifecycle", async () =>
    assert.equal(twin.tags().length, SEEDED + 4, "after uninstalling"),
  );
  // While the add-on is away, somebody archives a tag. The new installation brings it back, which shows that its set-up ran.
  const { id } = named("Travel")[0];
  const { status } = await twin.user("PUT", `{ws}/tags/${id}`, {
    name: "Travel",
    archived: true,
  });
  assert.equal(status, 200, "the test could not archive Travel");
  await check("lifecycle", () => twin.install());
  await eventually(
    () => check("write", async () => exactlyOne("Travel")),
    SETUP_MS,
  );
  await sleep(1000);
  await check("write", async () => {
    for (const name of [
      "Billable-Review",
      "Overtime",
      "On-call",
      "Travel",
      "Client Visit",
      "Training",
      "Workshop",
    ])
      exactlyOne(name);
    assert.equal(twin.tags().length, SEEDED + 4);
  });
});
