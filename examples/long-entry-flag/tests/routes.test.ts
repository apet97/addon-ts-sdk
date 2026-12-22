import assert from "node:assert/strict";
import { test } from "node:test";
import { startTwin } from "./twin.js";

// Each test starts the add-on against the local Clockify emulator and opens a page or calls a view or
// action the way Clockify does, with a signed token. Run them with npm test. A failing handler prints a
// [clockify-addon] line with the cause.
test("page /components/flagged", async (t) => {
  const twin = await startTwin(t, { now: "2026-11-04T12:00:00Z" });
  const open = async () => {
    const page = await twin.clock.sendComponent("/components/flagged");
    assert.equal(page.status, 200);
    return page.text();
  };
  assert.match(await open(), /No flagged entries this week\./);
  // The threshold is 10 hours, and an entry of exactly 10 hours is not longer.
  for (const end of ["2026-11-03T16:00:00Z", "2026-11-03T18:00:00Z"]) {
    const saved = await twin.user("POST", "/time-entries", {
      start: "2026-11-03T06:00:00Z",
      end,
      description: "Night shift",
    });
    assert.ok(saved.status < 300, JSON.stringify(saved.body));
  }
  const list = await open();
  assert.equal(list.match(/<li[ >]/g)?.length, 1);
  assert.match(list, /Mock User · 2026-11-03 06:00 UTC · 12 h 0 min/);
  assert.equal(
    (await twin.clock.sendComponent("/components/flagged", { role: "member" }))
      .status,
    403,
  );
});
