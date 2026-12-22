import assert from "node:assert/strict";
import { test } from "node:test";
import { startTwin } from "./twin.js";

test("the page lists the entries shorter than the minimum, with their length", async (t) => {
  const { clock, user } = await startTwin(t);
  // The minimum is 5 minutes, so the entry of exactly 5 minutes is long enough.
  for (const end of ["09:04:59", "09:05:00", "09:30:00"]) {
    const { status, body } = await user("POST", "/time-entries", {
      description: "Review",
      start: "2026-12-01T09:00:00Z",
      end: `2026-12-01T${end}Z`,
    });
    assert.equal(status, 201, JSON.stringify(body));
  }
  const page = await (await clock.sendComponent("/components/review")).text();
  assert.deepEqual(page.match(/<li>[^<]*/g), ["<li>4 min 59 s"]);
});
