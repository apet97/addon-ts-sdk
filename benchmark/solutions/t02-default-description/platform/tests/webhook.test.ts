import assert from "node:assert/strict";
import { test } from "node:test";
import { startTwin } from "./twin.js";

test("a placeholder description becomes the default text", async (t) => {
  const twin = await startTwin(t);
  const create = async (day: string, description: string) =>
    (
      await twin.user("POST", "/time-entries", {
        start: `2026-11-${day}T09:00:00Z`,
        end: `2026-11-${day}T10:00:00Z`,
        description,
      })
    ).body.id as string;
  const description = async (id: string) =>
    (await twin.user("GET", "/time-entries/" + id)).body.description;

  const placeholders = ["-", ".", "todo", " TBD ", "N/A"];
  const ids = [];
  for (const [index, text] of placeholders.entries())
    ids.push(await create(String(index + 2).padStart(2, "0"), text));
  for (const id of ids) assert.equal(await description(id), "General work");

  const kept = await create("10", "Coding - todo list");
  assert.equal(await description(kept), "Coding - todo list");

  const saved = await twin.clock.sendLifecycle("SETTINGS_UPDATED", {
    settings: [
      { id: "defaultDescription", name: "Default", value: "Admin tasks" },
    ],
  });
  assert.ok(saved.ok);
  assert.equal(await description(await create("11", "todo")), "Admin tasks");
});
