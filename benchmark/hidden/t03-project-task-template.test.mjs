import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { check, eventually, openTwin } from "../grader/twin.mjs";

let twin;
before(async () => {
  twin = await openTwin();
  await twin.install();
});
after(() => twin?.close());

const taskNames = (projectId) =>
  twin.emulator.state.tasks
    .filter((task) => task.projectId === projectId)
    .map((task) => task.name)
    .sort();

let apollo;
test("a new project gets the default tasks", async () => {
  apollo = await twin.create("{ws}/projects", { name: "Apollo" });
  await check("webhook", () =>
    eventually(() =>
      assert.deepEqual(taskNames(apollo.id), [
        "Execution",
        "Planning",
        "Review",
      ]),
    ),
  );
});

test("a repeated delivery does not duplicate tasks", async () => {
  await twin.replay("NEW_PROJECT");
  await twin.settle(1000);
  await check("webhook", () =>
    assert.deepEqual(taskNames(apollo.id), ["Execution", "Planning", "Review"]),
  );
});

test("the taskNames setting is trimmed and split on commas", async () => {
  await twin.settings([
    { id: "taskNames", name: "taskNames", value: " Design,  Build ,, Test " },
  ]);
  const zeus = await twin.create("{ws}/projects", { name: "Zeus" });
  await check("lifecycle", () =>
    eventually(() =>
      assert.deepEqual(taskNames(zeus.id), ["Build", "Design", "Test"]),
    ),
  );
});
