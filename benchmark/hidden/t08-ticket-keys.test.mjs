import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { entry } from "../grader/fixtures.mjs";
import { check, eventually, openTwin } from "../grader/twin.mjs";

const seeded = entry({
  start: "2026-11-01T09:00:00Z",
  hours: 1,
  description: "seeded abc-5",
});
let twin;
before(async () => {
  twin = await openTwin({ seed: { entries: [seeded] } });
  await twin.install();
});
after(() => twin?.close());

test("lower-case ticket keys become upper case", async () => {
  const { id } = await twin.createEntry({
    start: "2026-11-02T09:00:00Z",
    end: "2026-11-02T10:00:00Z",
    description: "fix abc-12 login and xy-7",
  });
  await check("webhook", () =>
    eventually(() =>
      assert.equal(twin.entry(id).description, "fix ABC-12 login and XY-7"),
    ),
  );
});

test("descriptions without a key are unchanged", async () => {
  const { id } = await twin.createEntry({
    start: "2026-11-03T09:00:00Z",
    end: "2026-11-03T10:00:00Z",
    description: "Team meeting",
  });
  await twin.settle(800);
  await check("write", () =>
    assert.equal(twin.entry(id).description, "Team meeting"),
  );
});

const payload = () => ({
  ...twin.entry(seeded.id),
  workspaceId: twin.workspaceId,
});

test("a delivery with a forged signature is refused and changes nothing", async () => {
  const status = await twin.forge("NEW_TIME_ENTRY", payload());
  await twin.settle(800);
  await check("auth", () => {
    assert.ok([401, 403].includes(status), `answered ${status}`);
    assert.equal(twin.entry(seeded.id).description, "seeded abc-5");
  });
});

test("a delivery without a signature is refused and changes nothing", async () => {
  const status = await twin.forge("NEW_TIME_ENTRY", payload(), null);
  await twin.settle(800);
  await check("auth", () => {
    assert.ok([401, 403].includes(status), `answered ${status}`);
    assert.equal(twin.entry(seeded.id).description, "seeded abc-5");
  });
});
