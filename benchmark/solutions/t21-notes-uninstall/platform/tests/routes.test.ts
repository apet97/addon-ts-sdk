import assert from "node:assert/strict";
import { test } from "node:test";
import { startTwin } from "./twin.js";

test("POST /api/notes and GET /api/notes", async (t) => {
  const twin = await startTwin(t);
  const add = (text?: unknown) =>
    twin.call("/api/notes", { method: "POST", body: { text } });
  const texts = async () => {
    const { status, body } = await twin.call("/api/notes");
    assert.equal(status, 200, JSON.stringify(body));
    return (body.notes as { id: string; text: string }[]).map(
      (note) => note.text,
    );
  };

  assert.deepEqual(await texts(), []);
  const first = await add("first");
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.text, "first");
  assert.equal(typeof first.body.id, "string");
  const second = await add("second");
  assert.notEqual(second.body.id, first.body.id);
  assert.deepEqual(await texts(), ["first", "second"]);
  // A member reads and writes the same notepad.
  assert.equal((await twin.call("/api/notes", { role: "member" })).status, 200);

  for (const empty of ["", "   ", undefined, 5])
    assert.equal((await add(empty)).status, 400, JSON.stringify(empty));
  assert.deepEqual(await texts(), ["first", "second"]);

  // Uninstalling deletes the notes: a new installation starts empty.
  assert.ok((await twin.clock.sendLifecycle("DELETED")).ok);
  assert.ok((await twin.clock.sendLifecycle("INSTALLED")).ok);
  assert.deepEqual(await texts(), []);

  assert.equal(
    (await twin.anonymous("/api/notes", { method: "POST" })).status,
    401,
  );
  assert.equal((await twin.anonymous("/api/notes")).status, 401);
});
