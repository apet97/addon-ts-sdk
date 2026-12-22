import assert from "node:assert/strict";
import { test } from "node:test";
import { startTwin } from "./twin.js";

// Each test starts the add-on against the local Clockify emulator and opens a page or calls a view or
// action the way Clockify does, with a signed token. Run them with npm test. A failing handler prints a
// [clockify-addon] line with the cause.
test("page /components/review", async (t) => {
  const twin = await startTwin(t);
  const open = async () => {
    const page = await twin.clock.sendComponent("/components/review");
    assert.equal(page.status, 200);
    return page.text();
  };
  assert.match(await open(), /No short entries\./);
  // The minimum is 5 minutes, and an entry of exactly 5 minutes is not shorter.
  for (const end of ["2026-11-03T09:05:00Z", "2026-11-03T09:04:59Z"]) {
    const saved = await twin.user("POST", "/time-entries", {
      start: "2026-11-03T09:00:00Z",
      end,
      description: "Call",
    });
    assert.ok(saved.status < 300, JSON.stringify(saved.body));
  }
  const list = await open();
  assert.equal(list.match(/<li[ >]/g)?.length, 1);
  assert.match(list, /Mock User · 4 min 59 s/);
  assert.equal(
    (await twin.clock.sendComponent("/components/review", { role: "member" }))
      .status,
    403,
  );
});
