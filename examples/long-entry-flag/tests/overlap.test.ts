import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { startTwin } from "./twin.js";

const ENTRY = {
  start: "2026-11-02T09:00:00Z",
  end: "2026-11-02T21:00:00Z",
  description: "Work",
};

/** A refusal of Clockify that says nothing about the entry. */
interface Refusal {
  readonly status: number;
  readonly code: number;
  readonly message: string;
}

/**
 * A long entry with its tag and its row. `meanwhile` runs once, between Clockify's next answer about the entry and the
 * moment the add-on gets it: the webhook of the change that it makes arrives while the handler of another one still
 * runs. `refusal` answers the add-on's reads of the entry in place of Clockify.
 */
async function office(t: TestContext) {
  const at: { meanwhile?: () => Promise<unknown>; refusal?: Refusal } = {};
  const twin = await startTwin(t, {
    now: "2026-11-02T22:00:00Z",
    async transport(request, next) {
      const { pathname } = new URL(request.url);
      if (request.method !== "GET" || !/\/time-entries\/\w+$/.test(pathname))
        return next(request);
      if (at.refusal) {
        const { status, ...body } = at.refusal;
        return Response.json(body, { status });
      }
      const answer = await next(request);
      const { meanwhile } = at;
      at.meanwhile = undefined;
      await meanwhile?.();
      return answer;
    },
  });
  const { clock } = twin;
  const save = async (method: string, path: string, body?: object) => {
    const reply = await twin.user(method, path, body);
    assert.ok(reply.status < 300, `${method}: ${JSON.stringify(reply.body)}`);
    return reply.body;
  };
  const { id } = await save("POST", "/time-entries", ENTRY);
  const path = `/time-entries/${id}`;
  const payload = JSON.parse(clock.events[0]!.requestBody) as object;
  const before = clock.events.length;
  return Object.assign(at, {
    edit: async () => {
      const { tagIds } = (await twin.user("GET", path)).body;
      return save("PUT", path, { ...ENTRY, tagIds, description: "Changed" });
    },
    remove: () => save("DELETE", path),
    restore: () => clock.act("timeEntries.restore", { timeEntryId: id }),
    /** Send a webhook about the entry and return what the add-on answers. */
    deliver: async (event: string) =>
      (await clock.sendWebhook(event, payload)).status,
    /** Each webhook of the test and the add-on's last answer. 202: the entry was busy, so the webhook waited. */
    webhooks: () =>
      clock.events
        .slice(before)
        .map(({ eventType, attempts }) => [
          eventType,
          attempts.at(-1)?.statusCode,
        ]),
    rows: async () =>
      (await twin.db!.run(sql("SELECT entry_id FROM flagged_entries", [])))
        .length,
  });
}

test("an update that overlaps the deletion of its entry does not bring the entry back", async (t) => {
  const at = await office(t);
  assert.equal(await at.rows(), 1);
  at.meanwhile = at.remove;
  await at.edit();
  assert.equal(await at.rows(), 0);
  assert.deepEqual(at.webhooks(), [
    ["TIME_ENTRY_UPDATED", 204],
    ["TIME_ENTRY_DELETED", 202],
  ]);
});

test("a deletion that overlaps the restoring of its entry does not take the entry out", async (t) => {
  const at = await office(t);
  at.meanwhile = at.restore;
  await at.remove();
  assert.equal(await at.rows(), 1);
  assert.deepEqual(at.webhooks(), [
    ["TIME_ENTRY_DELETED", 204],
    ["TIME_ENTRY_RESTORED", 202],
    ["NEW_TIME_ENTRY", 202],
  ]);
});

test("a refused read is no proof of a deletion: the delivery fails and the entry stays", async (t) => {
  const at = await office(t);
  for (const refusal of [
    { status: 401, code: 4017, message: "Token is not valid" },
    {
      status: 401,
      code: 401,
      message: "Addon with id a1 does not have permission X.",
    },
    { status: 403, code: 403, message: "Forbidden" },
    { status: 400, code: 501, message: "Something else" },
  ])
    for (const event of ["TIME_ENTRY_UPDATED", "TIME_ENTRY_DELETED"]) {
      at.refusal = refusal;
      const told = `${event}: ${refusal.status} ${refusal.message}`;
      assert.equal(await at.deliver(event), 500, told);
      assert.equal(await at.rows(), 1, told);
    }
  // The same delivery passes when Clockify answers.
  at.refusal = undefined;
  assert.equal(await at.deliver("TIME_ENTRY_DELETED"), 204);
  assert.equal(await at.rows(), 1);
});

/** Save a long entry while a person changes it: `change` is their save, in the moment of the add-on's first call of `method` /tags. */
async function editDuringTagCall(
  t: TestContext,
  method: "GET" | "POST",
  change: object,
) {
  let changed = false;
  const twin = await startTwin(t, {
    now: "2026-11-02T22:00:00Z",
    async transport(request, next) {
      const answer = await next(request);
      const { pathname } = new URL(request.url);
      if (changed || !pathname.endsWith("/tags") || request.method !== method)
        return answer;
      changed = true;
      const { id } = twin.clock.state.entries.at(-1)!;
      const edit = { ...ENTRY, ...change };
      const saved = await twin.user("PUT", `/time-entries/${id}`, edit);
      assert.equal(saved.status, 200, JSON.stringify(saved.body));
      return answer;
    },
  });
  const { id } = (await twin.user("POST", "/time-entries", ENTRY)).body;
  assert.ok(changed, `The add-on made no ${method} /tags.`);
  const { body } = await twin.user("GET", `/time-entries/${id}`);
  const rows = await twin.db!.run(sql("SELECT * FROM flagged_entries", []));
  return {
    description: body.description as string,
    end: body.timeInterval.end as string,
    tags: body.tagIds.length as number,
    rows: rows.length,
  };
}

for (const method of ["GET", "POST"] as const) {
  const call = method === "GET" ? "looks for its tag" : "creates its tag";

  test(`a text that a person writes while the add-on ${call} stays`, async (t) => {
    const description = "Work, with Ana";
    assert.deepEqual(await editDuringTagCall(t, method, { description }), {
      description,
      end: ENTRY.end,
      tags: 1,
      rows: 1,
    });
  });

  test(`an entry that a person shortens while the add-on ${call} stays short, without tag and row`, async (t) => {
    const end = "2026-11-02T17:00:00Z";
    assert.deepEqual(await editDuringTagCall(t, method, { end }), {
      description: ENTRY.description,
      end,
      tags: 0,
      rows: 0,
    });
  });
}
