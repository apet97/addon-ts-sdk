import assert from "node:assert/strict";
import { test } from "node:test";
import { startTwin } from "./harness.js";

test("a hashtag in the description sets the billable flag", async (t) => {
  const twin = await startTwin(t);
  const create = async (body: object) =>
    (await twin.user("POST", "/time-entries", body)).body.id as string;
  const read = async (id: string) =>
    (await twin.user("GET", "/time-entries/" + id)).body;

  const make = (day: number, description: string, billable: boolean) =>
    create({
      start: `2026-11-0${day}T09:00:00Z`,
      end: `2026-11-0${day}T10:00:00Z`,
      description,
      billable,
    });
  const internal = await make(2, "Planning #Internal", true);
  assert.equal((await read(internal)).billable, false);
  assert.equal((await read(internal)).description, "Planning #Internal");
  assert.equal(
    (await read(await make(3, "Fix bug #BILLABLE", false))).billable,
    true,
  );
  assert.equal(
    (await read(await make(4, "Lunch with client", true))).billable,
    true,
  );
  assert.equal((await read(await make(5, "Reading", false))).billable, false);
});
