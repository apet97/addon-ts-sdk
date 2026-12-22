import assert from "node:assert/strict";
import { test } from "node:test";
import { startTwin } from "./twin.js";

test("an entry of the threshold gets the prefix, a shorter one does not, and a threshold of 0 marks no entry", async (t) => {
  const twin = await startTwin(t);
  const save = async (day: string, description: string, end = "16:00") => {
    const entry = { start: `${day}T08:00:00Z`, end: `${day}T${end}:00Z` };
    const path = "/time-entries";
    const { id } = (await twin.user("POST", path, { ...entry, description }))
      .body;
    return (await twin.user("GET", `${path}/${id}`)).body.description;
  };
  assert.equal(await save("2026-11-02", "Eight"), "[LONG] Eight");
  assert.equal(await save("2026-11-04", "Shorter", "15:59"), "Shorter");
  // Clockify's settings form sends 0 for a field that an admin empties.
  const answer = await twin.clock.sendLifecycle("SETTINGS_UPDATED", {
    settings: [{ id: "thresholdHours", name: "Hours", value: 0 }],
  });
  assert.ok(answer.ok);
  assert.equal(await save("2026-11-03", "No threshold"), "No threshold");
});
