import assert from "node:assert/strict";
import { test } from "node:test";
import { startTwin } from "./harness.js";

test("a new project gets each task of the setting once", async (t) => {
  const twin = await startTwin(t);
  const tasks = async (projectId: string) =>
    (
      (await twin.user("GET", `/projects/${projectId}/tasks`)).body as {
        name: string;
      }[]
    )
      .map((task) => task.name)
      .sort();

  const apollo = (await twin.user("POST", "/projects", { name: "Apollo" }))
    .body;
  assert.deepEqual(await tasks(apollo.id), ["Execution", "Planning", "Review"]);

  // The same delivery again adds nothing.
  const again = await twin.clock.sendWebhook("NEW_PROJECT", {
    ...apollo,
    workspaceId: twin.clock.workspaceId,
  });
  assert.ok(again.ok, "the second delivery answered " + again.status);
  assert.deepEqual(await tasks(apollo.id), ["Execution", "Planning", "Review"]);

  await twin.settings({ taskNames: " Design,  Build ,, Test, Build " });
  const zeus = (await twin.user("POST", "/projects", { name: "Zeus" })).body;
  assert.deepEqual(await tasks(zeus.id), ["Build", "Design", "Test"]);
});
