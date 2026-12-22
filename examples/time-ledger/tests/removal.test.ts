import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { startTwin } from "./twin.js";

const ENTRY = {
  start: "2026-11-02T09:00:00Z",
  end: "2026-11-02T10:00:00Z",
  description: "Work",
};

/**
 * The add-on in one workspace. `overtake` lets the uninstall arrive once, between Clockify's answer to a request of the
 * add-on with this path and the moment the add-on gets it. `broken` fails each request of the add-on with this path.
 */
async function office(t: TestContext) {
  const at: { overtake?: RegExp; broken?: RegExp } = {};
  const twin = await startTwin(t, {
    now: "2026-11-02T22:00:00Z",
    async transport(request, next) {
      const { pathname } = new URL(request.url);
      if (at.broken?.test(pathname))
        return Response.json({ code: 500, message: "Broken" }, { status: 500 });
      const answer = await next(request);
      if (at.overtake?.test(pathname)) {
        at.overtake = undefined;
        await uninstall();
      }
      return answer;
    },
  });
  const { clock, app, db } = twin;
  const { workspaceId, addonId } = clock;
  async function uninstall() {
    assert.equal((await clock.sendLifecycle("DELETED")).status, 204);
  }
  return Object.assign(at, {
    clock,
    uninstall,
    async save(method: string, path: string, body?: object) {
      const reply = await twin.user(method, path, body);
      assert.ok(reply.status < 300, JSON.stringify(reply.body));
      return reply.body as { id: string };
    },
    /** Run the projection's job and return how it ended. */
    async reconcile() {
      const [run] = await twin.runSchedules();
      return run!.status;
    },
    rows: () => db!.run(sql("SELECT id, user_id, gone FROM entries", [])),
    /** The tables that still hold something of the workspace. */
    async left() {
      const counts = await app.residualData({ workspaceId, addonId });
      return Object.keys(counts).filter((table) => counts[table]);
    },
  });
}

test("a webhook that an uninstall overtakes leaves no row", async (t) => {
  // The entry is new, or the copy already has it and the uninstall deletes its row first.
  for (const known of [false, true]) {
    const at = await office(t);
    const entry = known && (await at.save("POST", "/time-entries", ENTRY));
    at.overtake = /\/time-entries\/\w+$/;
    if (entry) await at.save("DELETE", `/time-entries/${entry.id}`);
    else await at.save("POST", "/time-entries", ENTRY);
    assert.equal(at.overtake, undefined, "The add-on did not read the entry.");
    assert.deepEqual(await at.rows(), [], `known: ${known}`);
    assert.deepEqual(await at.left(), [], `known: ${known}`);
  }
});

test("a reconcile that an uninstall overtakes leaves no row", async (t) => {
  const at = await office(t);
  at.overtake = /\/user\/\w+\/time-entries$/;
  assert.notEqual(await at.reconcile(), "succeeded");
  assert.equal(at.overtake, undefined, "The add-on listed no entries.");
  assert.deepEqual(await at.rows(), []);
  assert.deepEqual(await at.left(), []);
});

test("an uninstall after a stopped reconcile empties every table", async (t) => {
  const at = await office(t);
  const [first, second] = at.clock.state.users as { id: string }[];
  at.broken = new RegExp(`/user/${second!.id}/time-entries$`);
  assert.equal(await at.reconcile(), "failed");
  assert.deepEqual(
    (await at.rows()).map((row) => row.user_id),
    [first!.id],
  );
  await at.uninstall();
  assert.deepEqual(await at.rows(), []);
  assert.deepEqual(await at.left(), []);
});
