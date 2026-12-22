import assert from "node:assert/strict";
import { test } from "node:test";
import { startTwin } from "./twin.js";

test("GET /api/entry-counts", async (t) => {
  const twin = await startTwin(t);
  const other = (twin.clock.state.users as { id: string }[]).find(
    (user) => user.id !== twin.clock.userId,
  )!.id;
  /** Create an entry as a person does, then let the twin deliver its webhook. */
  const create = async (day: number, userId?: string) => {
    const created = await twin.user(
      "POST",
      (userId ? `/user/${userId}` : "") + "/time-entries",
      {
        start: `2026-11-0${day}T09:00:00Z`,
        end: `2026-11-0${day}T10:00:00Z`,
        description: "Work",
      },
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));
    await twin.clock.advance(0);
    return created.body as { id: string };
  };
  const counts = async () => {
    const { status, body } = await twin.call("/api/entry-counts");
    assert.equal(status, 200, JSON.stringify(body));
    return body;
  };

  assert.deepEqual(await counts(), { counts: {} });
  const first = await create(2);
  await create(3);
  await create(4, other);
  assert.deepEqual(await counts(), {
    counts: { [twin.clock.userId]: 2, [other]: 1 },
  });

  // The same delivery again is not counted again.
  const delivery = twin.clock.events.find(
    (event) => event.eventType === "NEW_TIME_ENTRY",
  )!;
  const again = await twin.clock.sendWebhook(
    "NEW_TIME_ENTRY",
    JSON.parse(delivery.requestBody),
  );
  assert.ok(again.ok, "the second delivery answered " + again.status);
  assert.deepEqual(await counts(), {
    counts: { [twin.clock.userId]: 2, [other]: 1 },
  });

  const deleted = await twin.user("DELETE", "/time-entries/" + first.id);
  assert.equal(deleted.status, 204);
  await twin.clock.advance(0);
  assert.deepEqual(await counts(), {
    counts: { [twin.clock.userId]: 1, [other]: 1 },
  });

  // Clockify sends NEW_TIME_ENTRY with the old ID when a person undoes the deletion.
  const removed = twin.clock.events.find(
    (event) => event.eventType === "TIME_ENTRY_DELETED",
  )!;
  await twin.clock.act("timeEntries.restore", { timeEntryId: first.id });
  await twin.clock.advance(0);
  assert.deepEqual(await counts(), {
    counts: { [twin.clock.userId]: 2, [other]: 1 },
  });
  // The deletion arrives once more, after the undo.
  const late = await twin.clock.sendWebhook(
    "TIME_ENTRY_DELETED",
    JSON.parse(removed.requestBody),
  );
  assert.ok(late.ok, "the late deletion answered " + late.status);
  assert.deepEqual(await counts(), {
    counts: { [twin.clock.userId]: 2, [other]: 1 },
  });

  assert.equal(
    (await twin.call("/api/entry-counts", { role: "member" })).status,
    403,
  );
  assert.equal((await twin.anonymous("/api/entry-counts")).status, 401);
});
