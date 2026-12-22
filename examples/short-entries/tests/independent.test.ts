/**
 * Acceptance tests of the promises in README.md and workflow/request.md. People change entries in the emulator, and an
 * admin reads the page. Every expected length is worked out by hand from the entries of the test.
 */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { startTwin } from "./twin.js";

/** Monday 2 November 2026, 10:00 in New York, which left daylight-saving time the day before. */
const NOW = "2026-11-02T15:00:00Z";
const JOINED_PROJECT = "000000000000000000000a01";
const HIDDEN_PROJECT = "000000000000000000000a02";
const MINUTE = 60_000;

type Twin = Awaited<ReturnType<typeof startTwin>>;
type Send = Twin["clock"]["fetch"];

const start = (t: TestContext) =>
  startTwin(t, { now: NOW, timeZone: "America/New_York" });

/** One person's changes in Clockify. */
function person({ clock }: Twin, send: Send) {
  const api = async (method: string, path: string, body?: object) => {
    const response = await send(
      `${clock.backendUrl}/workspaces/${clock.workspaceId}${path}`,
      {
        method,
        headers: { "content-type": "application/json" },
        ...(body && { body: JSON.stringify(body) }),
      },
    );
    const text = await response.text();
    assert.ok(response.ok, `${method} ${path}: ${response.status} ${text}`);
    return text ? (JSON.parse(text) as { id: string }) : { id: "" };
  };
  return {
    /** Without an end, this starts the timer. */
    add: async (from: string, to?: string, projectId?: string) =>
      (
        await api("POST", "/time-entries", {
          start: from,
          ...(to && { end: to }),
          ...(projectId && { projectId }),
          description: "Work",
        })
      ).id,
    edit: (id: string, from: string, to?: string) =>
      api("PUT", `/time-entries/${id}`, {
        start: from,
        ...(to && { end: to }),
        description: "Work",
      }),
    remove: async (id: string) => {
      await api("GET", `/time-entries/${id}`);
      await api("DELETE", `/time-entries/${id}`);
    },
    stopTimer: (userId: string, end: string) =>
      api("PATCH", `/user/${userId}/time-entries`, { end }),
  };
}

/**
 * Split an entry. Clockify reports both parts: the first as updated, the second as new (measured 2026-12-22). The emulator
 * reports only the first, so the test sends the delivery about the second.
 */
async function split(clock: Twin["clock"], id: string, at: string) {
  const { record } = await clock.act("timeEntries.split", {
    timeEntryId: id,
    at,
  });
  await clock.advance(0);
  const [, second] = record as Record<string, unknown>[];
  // A delivery holds the task and the tags as objects, and neither `taskId` nor `tagIds`.
  const { taskId, tagIds, ...part } = second!;
  assert.ok(!taskId && ![tagIds].flat().filter(Boolean).length);
  const response = await clock.sendWebhook("NEW_TIME_ENTRY", {
    ...part,
    task: null,
    tags: [],
    hourlyRate: null,
    costRate: null,
    customFieldValues: [],
    isLocked: false,
  });
  assert.ok(response.ok, `NEW_TIME_ENTRY answered ${response.status}`);
}

/** The rows of the page as an admin sees them. */
async function rowsOf({ clock }: Twin): Promise<string[]> {
  const response = await clock.sendComponent("/components/review", {
    role: "admin",
  });
  const html = await response.text();
  assert.equal(response.status, 200, html);
  const rows = [...html.matchAll(/<li>(.*?)<\/li>/gs)].map(
    ([, row = ""]) => row,
  );
  assert.equal(html.includes("No short entries."), rows.length === 0);
  return rows;
}

/** The lengths the page lists, in text order because the promise names no order. */
const listed = async (twin: Twin) =>
  (await rowsOf(twin))
    .map((row) => /\d+ min \d+ s/.exec(row)?.[0] ?? row)
    .sort();

async function setMinimum({ clock }: Twin, value: number) {
  const { status } = await clock.sendLifecycle("SETTINGS_UPDATED", {
    settings: [
      { id: "minimumMinutes", name: "Shortest real entry, in minutes", value },
    ],
  });
  assert.ok(status < 300, `SETTINGS_UPDATED answered ${status}`);
}

test("The page lists the finished entries under 5 minutes of every person and project, and no others", async (t) => {
  const twin = await start(t);
  const owner = person(twin, twin.clock.fetch);
  const member = person(twin, twin.clock.asRole("member").fetch);
  assert.deepEqual(await listed(twin), []);
  await owner.add(
    "2026-11-02T09:00:00Z",
    "2026-11-02T09:03:00Z",
    JOINED_PROJECT,
  );
  await owner.add(
    "2026-11-02T10:00:00Z",
    "2026-11-02T10:45:00Z",
    JOINED_PROJECT,
  );
  await member.add(
    "2026-11-02T09:00:00Z",
    "2026-11-02T09:01:30Z",
    HIDDEN_PROJECT,
  );
  await member.add("2026-11-02T10:00:00Z", "2026-11-02T10:04:59Z");
  // Exactly the minimum is not shorter than it.
  await member.add("2026-11-02T11:00:00Z", "2026-11-02T11:05:00Z");
  assert.deepEqual(await listed(twin), [
    "1 min 30 s",
    "3 min 0 s",
    "4 min 59 s",
  ]);
});

test("Each listed entry shows who logged it and how long it is", async (t) => {
  const twin = await start(t);
  const other = twin.clock.asRole("member");
  await person(twin, twin.clock.fetch).add(
    "2026-11-02T09:00:00Z",
    "2026-11-02T09:03:00Z",
  );
  await person(twin, other.fetch).add(
    "2026-11-02T09:00:00Z",
    "2026-11-02T09:01:30Z",
  );
  const rows = await rowsOf(twin);
  assert.equal(rows.length, 2);
  // The emulator's names of the two people.
  for (const [userId, name, length] of [
    [twin.clock.userId, "Mock User", "3 min 0 s"],
    [other.userId, "Other User", "1 min 30 s"],
  ] as const) {
    const user = twin.clock.state.users.find(({ id }) => id === userId);
    assert.equal(user?.name, name);
    assert.ok(rows.includes(`${name} · ${length}`), rows.join("; "));
  }
});

test("An entry across midnight, a month's end, a week's end or a clock change counts once with its whole length", async (t) => {
  const twin = await start(t);
  const owner = person(twin, twin.clock.fetch);
  // Saturday 31 October 23:58 to Sunday 1 November 00:02 in New York (UTC-4).
  await owner.add("2026-11-01T03:58:00Z", "2026-11-01T04:02:00Z");
  // The clock goes back at 06:00Z: 01:59 to 01:01 on the wall, 2 minutes in fact.
  await owner.add("2026-11-01T05:59:00Z", "2026-11-01T06:01:00Z");
  // Sunday 23:59 to Monday 00:02 in New York (UTC-5).
  await owner.add("2026-11-02T04:59:00Z", "2026-11-02T05:02:00Z");
  // Two hours, of which only 1 minute is before midnight.
  await owner.add("2026-10-31T03:59:00Z", "2026-10-31T05:59:00Z");
  assert.deepEqual(await listed(twin), ["2 min 0 s", "3 min 0 s", "4 min 0 s"]);
});

test("A running timer is not listed, also when a short entry is set running again", async (t) => {
  const twin = await start(t);
  const owner = person(twin, twin.clock.fetch);
  const id = await owner.add("2026-11-02T14:57:00Z", "2026-11-02T14:59:00Z");
  assert.deepEqual(await listed(twin), ["2 min 0 s"]);
  await owner.edit(id, "2026-11-02T14:57:00Z");
  assert.deepEqual(await listed(twin), []);
  const member = person(twin, twin.clock.asRole("member").fetch);
  await member.add("2026-11-02T14:59:00Z");
  assert.deepEqual(await listed(twin), []);
});

test("A timer that is stopped after 1 minute is listed as soon as it stops", async (t) => {
  const twin = await start(t);
  const owner = person(twin, twin.clock.fetch);
  await owner.add("2026-11-02T14:58:00Z");
  await owner.stopTimer(twin.clock.userId, "2026-11-02T14:59:00Z");
  assert.deepEqual(await listed(twin), ["1 min 0 s"]);
});

test("An edited entry is listed with its new length, and leaves the page when it is long enough", async (t) => {
  const twin = await start(t);
  const owner = person(twin, twin.clock.fetch);
  const id = await owner.add("2026-11-02T09:00:00Z", "2026-11-02T10:00:00Z");
  assert.deepEqual(await listed(twin), []);
  await owner.edit(id, "2026-11-02T09:00:00Z", "2026-11-02T09:02:00Z");
  assert.deepEqual(await listed(twin), ["2 min 0 s"]);
  await owner.edit(id, "2026-11-02T08:59:15Z", "2026-11-02T09:02:00Z");
  assert.deepEqual(await listed(twin), ["2 min 45 s"]);
  await owner.edit(id, "2026-11-02T08:30:00Z", "2026-11-02T09:02:00Z");
  assert.deepEqual(await listed(twin), []);
  // The webhook of this edit has the same payload as that of the first one, and it is no repeat.
  await owner.edit(id, "2026-11-02T09:00:00Z", "2026-11-02T09:02:00Z");
  assert.deepEqual(await listed(twin), ["2 min 0 s"]);
});

test("A deleted entry leaves the page, and comes back when a person restores it", async (t) => {
  const twin = await start(t);
  const owner = person(twin, twin.clock.fetch);
  const id = await owner.add("2026-11-02T09:00:00Z", "2026-11-02T09:03:00Z");
  await owner.add("2026-11-02T10:00:00Z", "2026-11-02T10:04:00Z");
  await owner.remove(id);
  assert.deepEqual(await listed(twin), ["4 min 0 s"]);
  await twin.clock.act("timeEntries.restore", { timeEntryId: id });
  assert.deepEqual(await listed(twin), ["3 min 0 s", "4 min 0 s"]);
});

test("A changed minimum applies at once to the entries that are already there", async (t) => {
  const twin = await start(t);
  const owner = person(twin, twin.clock.fetch);
  await owner.add("2026-11-02T09:00:00Z", "2026-11-02T09:03:00Z");
  await owner.add("2026-11-02T10:00:00Z", "2026-11-02T10:12:00Z");
  assert.deepEqual(await listed(twin), ["3 min 0 s"]);
  await setMinimum(twin, 15);
  assert.deepEqual(await listed(twin), ["12 min 0 s", "3 min 0 s"]);
  await setMinimum(twin, 2);
  assert.deepEqual(await listed(twin), []);
});

test("A webhook that Clockify sends twice lists its entry once", async (t) => {
  const twin = await start(t);
  const owner = person(twin, twin.clock.fetch);
  await owner.add("2026-11-02T09:00:00Z", "2026-11-02T09:03:00Z");
  const event = twin.clock.events.at(-1);
  assert.ok(event?.attempts[0]);
  const again = await twin.clock.sendWebhook(
    event.eventType,
    JSON.parse(event.requestBody),
    { idempotencyKey: event.attempts[0].id },
  );
  assert.ok(again.ok, `The repeated webhook answered ${again.status}`);
  assert.deepEqual(await listed(twin), ["3 min 0 s"]);
});

test("A change that arrives late, after Clockify failed, neither gets lost nor undoes a newer change", async (t) => {
  const twin = await start(t);
  const { clock } = twin;
  const owner = person(twin, clock.fetch);
  clock.inject({
    kind: "server-error",
    operation: "timeEntries.get",
    caller: "addon",
    remaining: 100,
  });
  const edited = await owner.add(
    "2026-11-02T09:00:00Z",
    "2026-11-02T09:03:00Z",
  );
  await owner.add("2026-11-02T10:00:00Z", "2026-11-02T10:04:00Z");
  assert.deepEqual(
    clock.events.map((event) => event.status),
    ["RETRYING", "RETRYING"],
  );
  clock.clearFaults();
  // The edit to one hour arrives before the first webhook of the same entry.
  await owner.edit(edited, "2026-11-02T09:00:00Z", "2026-11-02T10:00:00Z");
  assert.deepEqual(await listed(twin), []);
  await clock.advance(2 * MINUTE);
  assert.deepEqual(
    clock.events.map((event) => event.status),
    ["SUCCEEDED", "SUCCEEDED", "SUCCEEDED"],
  );
  assert.deepEqual(await listed(twin), ["4 min 0 s"]);
});

test("A webhook without a person's name keeps the name it had, or shows the user ID", async (t) => {
  const twin = await start(t);
  const { clock } = twin;
  const owner = person(twin, clock.fetch);
  await owner.add("2026-11-02T09:00:00Z", "2026-11-02T09:03:00Z");
  const event = clock.events.at(-1)!;
  const nameless = JSON.parse(event.requestBody) as Record<string, unknown>;
  delete nameless.user;
  assert.ok((await clock.sendWebhook(event.eventType, nameless)).ok);
  assert.deepEqual(await rowsOf(twin), ["Mock User · 3 min 0 s"]);

  clock.inject({ kind: "server-error", remaining: 1, caller: "addon" });
  await owner.add("2026-11-02T10:00:00Z", "2026-11-02T10:01:00Z");
  const failed = JSON.parse(clock.events.at(-1)!.requestBody) as object;
  const answer = await clock.sendWebhook("NEW_TIME_ENTRY", {
    ...failed,
    user: undefined,
  });
  assert.ok(answer.ok);
  assert.deepEqual(await rowsOf(twin), [
    `${clock.userId} · 1 min 0 s`,
    "Mock User · 3 min 0 s",
  ]);
});

test("A new entry that Clockify does not show yet is listed", async (t) => {
  // After five answers the delivery fails, and Clockify sends it again a minute later.
  for (const [status, remaining, delivery] of [
    [404, 1, "SUCCEEDED"],
    [400, 1, "SUCCEEDED"],
    [404, 5, "RETRYING"],
  ] as const) {
    const twin = await start(t);
    const { clock } = twin;
    clock.inject({
      kind: "not-visible",
      resource: "timeEntries",
      status,
      remaining,
      caller: "addon",
    });
    const owner = person(twin, clock.fetch);
    await owner.add("2026-11-02T09:00:00Z", "2026-11-02T09:03:00Z");
    assert.equal(clock.clearFaults(), 0, "The add-on did not meet the fault.");
    assert.equal(clock.events[0]!.status, delivery);
    if (delivery === "RETRYING") await clock.advance(MINUTE);
    assert.deepEqual(
      await listed(twin),
      ["3 min 0 s"],
      `${remaining} times ${status}`,
    );
  }
});

test("A deletion that arrives again after the entry was restored does not take it off the page", async (t) => {
  const twin = await start(t);
  const { clock } = twin;
  const owner = person(twin, clock.fetch);
  const id = await owner.add("2026-11-02T09:00:00Z", "2026-11-02T09:03:00Z");
  await owner.remove(id);
  assert.deepEqual(await listed(twin), []);
  const deleted = clock.events.at(-1)!;
  assert.equal(deleted.eventType, "TIME_ENTRY_DELETED");
  await clock.act("timeEntries.restore", { timeEntryId: id });
  const body = JSON.parse(deleted.requestBody) as object;
  assert.ok((await clock.sendWebhook("TIME_ENTRY_DELETED", body)).ok);
  assert.deepEqual(await listed(twin), ["3 min 0 s"]);
});

test("A late deletion that Clockify does not let the add-on check leaves the entry on the page", async (t) => {
  const twin = await start(t);
  const { clock } = twin;
  const owner = person(twin, clock.fetch);
  const id = await owner.add("2026-11-02T09:00:00Z", "2026-11-02T09:03:00Z");
  await owner.remove(id);
  const deleted = clock.events.at(-1)!;
  await clock.act("timeEntries.restore", { timeEntryId: id });
  assert.deepEqual(await listed(twin), ["3 min 0 s"]);
  const body = JSON.parse(deleted.requestBody) as object;
  // Clockify answers 401 to the add-on's read, or fails. Neither says that the entry is gone.
  for (const kind of ["expired-token", "server-error"] as const) {
    clock.inject({
      kind,
      operation: "timeEntries.get",
      remaining: 100,
      caller: "addon",
    });
    const answer = await clock.sendWebhook("TIME_ENTRY_DELETED", body);
    clock.clearFaults();
    assert.equal(answer.status, 500, kind);
    assert.deepEqual(await listed(twin), ["3 min 0 s"], kind);
  }
});

test("A split corrects the first part and lists the new part", async (t) => {
  const twin = await start(t);
  const { clock } = twin;
  const owner = person(twin, clock.fetch);
  const short = await owner.add("2026-11-02T11:00:00Z", "2026-11-02T11:04:00Z");
  const long = await owner.add("2026-11-02T09:00:00Z", "2026-11-02T10:00:00Z");
  assert.deepEqual(await listed(twin), ["4 min 0 s"]);
  // 4 minutes become 1 + 3, and an hour becomes 3 + 57.
  await split(clock, short, "2026-11-02T11:01:00Z");
  assert.deepEqual(await listed(twin), ["1 min 0 s", "3 min 0 s"]);
  await split(clock, long, "2026-11-02T09:03:00Z");
  assert.deepEqual(await listed(twin), ["1 min 0 s", "3 min 0 s", "3 min 0 s"]);
});

test("An entry of exactly a fractional minimum is not listed", async (t) => {
  const twin = await start(t);
  const owner = person(twin, twin.clock.fetch);
  await setMinimum(twin, 8.3);
  // 8.3 minutes are 498 s, or 8 min 18 s.
  await owner.add("2026-11-02T09:00:00Z", "2026-11-02T09:08:18Z");
  assert.deepEqual(await listed(twin), []);
  await owner.add("2026-11-02T10:00:00Z", "2026-11-02T10:08:17Z");
  assert.deepEqual(await listed(twin), ["8 min 17 s"]);
});

test("Only an owner or admin can open the page", async (t) => {
  const twin = await start(t);
  const owner = person(twin, twin.clock.fetch);
  await owner.add("2026-11-02T09:00:00Z", "2026-11-02T09:03:00Z");
  for (const role of ["member", "project_manager", "team_manager"] as const) {
    const refused = await twin.clock.sendComponent("/components/review", {
      role,
    });
    assert.equal(refused.status, 403, role);
    assert.doesNotMatch(await refused.text(), /3 min/, role);
  }
  assert.equal((await twin.anonymous("/components/review")).status, 401);
  for (const role of ["owner", "admin"] as const) {
    const page = await twin.clock.sendComponent("/components/review", { role });
    assert.match(await page.text(), /3 min 0 s<\/li>/, role);
  }
});
