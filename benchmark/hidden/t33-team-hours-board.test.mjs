import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { entry, OTHER, OWNER } from "../grader/fixtures.mjs";
import { check, eventually, openTwin } from "../grader/twin.mjs";

const VIEW = "/api/team-hours";
let twin;
before(async () => {
  const start = "2026-11-02T09:00:00Z";
  const running = entry({
    user: OTHER,
    start: "2026-12-16T11:00:00Z",
    hours: 1,
  });
  twin = await openTwin({
    seed: {
      entries: [
        entry({ start, hours: 1.5 }),
        entry({ user: OTHER, start, hours: 2 }),
        entry({ user: OTHER, start: "2024-03-04T09:00:00Z", hours: 0.25 }),
        {
          ...running,
          timeInterval: { ...running.timeInterval, end: null, duration: null },
        },
      ],
    },
  });
  await twin.install();
});
after(() => twin?.close());

/** What the board must show: the finished entries that Clockify has now. */
function expected() {
  const people = new Map();
  for (const { userId, timeInterval } of twin.emulator.state.entries) {
    if (!timeInterval.end) continue;
    const row = people.get(userId) ?? { userId, entries: 0, seconds: 0 };
    row.entries += 1;
    row.seconds +=
      (Date.parse(timeInterval.end) - Date.parse(timeInterval.start)) / 1000;
    people.set(userId, row);
  }
  return [...people.values()].sort((a, b) => (a.userId < b.userId ? -1 : 1));
}

async function board() {
  const { status, body } = await twin.call(VIEW);
  assert.equal(status, 200, `answered ${status}`);
  return body.people;
}
const boardIsRight = (category, ms) =>
  check(category, () =>
    eventually(async () => assert.deepEqual(await board(), expected()), ms),
  );
/** The board after deliveries that must not change it. They get time to do harm first. */
async function boardStaysRight() {
  await twin.settle(1200);
  await check("webhook", async () =>
    assert.deepEqual(await board(), expected()),
  );
}

const finish = (id, start, end) =>
  twin.user("PUT", `{ws}/time-entries/${id}`, {
    start,
    end,
    description: twin.entry(id).description,
    billable: twin.entry(id).billable,
  });

/** Deliver a version of the entry that a newer change has replaced, for the first time. */
async function deliverLate(id, end) {
  const sent = [...twin.emulator.events]
    .reverse()
    .find(
      ({ requestBody }) =>
        JSON.parse(requestBody).id === id &&
        requestBody.includes("timeInterval"),
    );
  const payload = JSON.parse(sent.requestBody);
  const seconds =
    (Date.parse(end) - Date.parse(payload.timeInterval.start)) / 1000;
  await twin.emulator.sendWebhook("TIME_ENTRY_UPDATED", {
    ...payload,
    timeInterval: { ...payload.timeInterval, end, duration: `PT${seconds}S` },
  });
}

let changed;
let removed;

test("the board has the entries from before the installation", async () => {
  await boardIsRight("read", 20_000);
  const people = await board();
  await check("read", () => {
    assert.ok(people.some(({ userId }) => userId === OWNER));
    assert.ok(people.some(({ userId }) => userId === OTHER));
  });
});

test("a new entry and changed times are on the board", async () => {
  changed = await twin.createEntry({
    start: "2026-11-03T09:00:00Z",
    end: "2026-11-03T10:00:00Z",
    description: "a",
  });
  removed = await twin.createEntry(
    {
      start: "2026-11-04T09:00:00Z",
      end: "2026-11-04T11:00:00Z",
      description: "b",
    },
    OTHER,
  );
  await boardIsRight("webhook");
  const { status } = await finish(
    changed.id,
    "2026-11-03T09:00:00Z",
    "2026-11-03T12:00:00Z",
  );
  assert.equal(status, 200, "[harness] update refused");
  await boardIsRight("webhook");
});

test("a repeated delivery changes nothing", async () => {
  await twin.replay("NEW_TIME_ENTRY");
  await twin.replay("TIME_ENTRY_UPDATED");
  await boardStaysRight();
});

test("a late delivery of an older version changes nothing", async () => {
  await deliverLate(changed.id, "2026-11-03T09:30:00Z");
  await boardStaysRight();
});

test("a deleted entry leaves the board, and a late delivery does not bring it back", async () => {
  const { status } = await twin.user(
    "DELETE",
    `{ws}/time-entries/${removed.id}`,
  );
  assert.equal(status, 204, "[harness] delete refused");
  // Only this person's row, so that a wrong row of the test before does not fail this one.
  const row = (people) => people.find(({ userId }) => userId === OTHER);
  await check("webhook", () =>
    eventually(async () =>
      assert.deepEqual(row(await board()), row(expected())),
    ),
  );
  await twin.replay("TIME_ENTRY_DELETED");
  await deliverLate(removed.id, "2026-11-04T10:00:00Z");
  await twin.settle(1200);
  await check("webhook", async () =>
    assert.deepEqual(row(await board()), row(expected())),
  );
});

test("the view makes no request to Clockify", async () => {
  await twin.settle(1000);
  const mark = twin.mark();
  for (let reload = 0; reload < 5; reload++) await board();
  await check("read", () =>
    assert.deepEqual(
      twin.since(mark).map(({ action }) => action),
      [],
    ),
  );
});

test("a forged delivery changes nothing", async () => {
  const people = await board();
  const mark = twin.mark();
  const status = await twin.forge("TIME_ENTRY_DELETED", {
    id: changed.id,
    userId: OWNER,
    workspaceId: twin.workspaceId,
  });
  await check("auth", () =>
    assert.ok(status >= 400 && status < 500, `answered ${status}`),
  );
  await twin.settle(1200);
  await check("auth", async () => {
    assert.deepEqual(await board(), people);
    assert.equal(twin.since(mark).length, 0);
  });
});

test("the view refuses a request without a token", async () => {
  const response = await fetch(twin.addonUrl + VIEW);
  await check("auth", () =>
    assert.ok(
      [401, 403].includes(response.status),
      `answered ${response.status}`,
    ),
  );
});
