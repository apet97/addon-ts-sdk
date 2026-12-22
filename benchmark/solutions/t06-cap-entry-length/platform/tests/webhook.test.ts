import assert from "node:assert/strict";
import { test } from "node:test";
import { startTwin } from "./twin.js";

test("an entry longer than the maximum ends the maximum after its start", async (t) => {
  const twin = await startTwin(t);
  const create = async (body: object) =>
    (await twin.user("POST", "/time-entries", body)).body.id as string;
  const read = async (id: string) =>
    (await twin.user("GET", "/time-entries/" + id)).body;

  const end = async (id: string) =>
    Date.parse((await read(id)).timeInterval.end);
  const long = await create({
    start: "2026-11-02T06:00:00Z",
    end: "2026-11-03T02:00:00Z",
    description: "Forgot timer",
    billable: true,
  });
  assert.equal(await end(long), Date.parse("2026-11-02T18:00:00Z"));
  const capped = await read(long);
  assert.equal(
    Date.parse(capped.timeInterval.start),
    Date.parse("2026-11-02T06:00:00Z"),
  );
  assert.equal(capped.description, "Forgot timer");
  assert.equal(capped.billable, true);

  const exact = await create({
    start: "2026-11-04T08:00:00Z",
    end: "2026-11-04T20:00:00Z",
    description: "Twelve",
  });
  assert.equal(await end(exact), Date.parse("2026-11-04T20:00:00Z"));
  // A save with the same end changes nothing that a person sees, so look at the requests.
  const saves = twin.clock.requests.filter(({ method }) => method === "PUT");
  assert.equal(saves.length, 1, "only the long entry is saved");

  const saved = await twin.clock.sendLifecycle("SETTINGS_UPDATED", {
    settings: [{ id: "maxHours", name: "Hours", value: 4 }],
  });
  assert.ok(saved.ok);
  const five = await create({
    start: "2026-11-05T08:00:00Z",
    end: "2026-11-05T13:00:00Z",
    description: "Five",
  });
  assert.equal(await end(five), Date.parse("2026-11-05T12:00:00Z"));
});
