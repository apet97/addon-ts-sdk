import assert from "node:assert/strict";
import { test } from "node:test";
import { startTwin } from "./harness.js";

test("ticket keys in a new description become upper case", async (t) => {
  const twin = await startTwin(t);
  const create = async (body: object) =>
    (await twin.user("POST", "/time-entries", body)).body.id as string;
  const read = async (id: string) =>
    (await twin.user("GET", "/time-entries/" + id)).body;

  const make = (day: number, description: string) =>
    create({
      start: `2026-11-0${day}T09:00:00Z`,
      end: `2026-11-0${day}T10:00:00Z`,
      description,
    });
  const description = async (id: string) => (await read(id)).description;
  assert.equal(
    await description(await make(2, "fix abc-12 login and xy-7")),
    "fix ABC-12 login and XY-7",
  );
  assert.equal(
    await description(await make(3, "Team meeting")),
    "Team meeting",
  );
  assert.equal(
    await description(await make(4, "Follow-up on ABC-12, 10-12 and re-test")),
    "Follow-up on ABC-12, 10-12 and re-test",
  );
});
