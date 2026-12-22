// Acceptance tests of the README's promises. Every expected value is worked out by hand from the entries each test
// saves.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { startTwin } from "./twin.js";

const WEDNESDAY = "2026-11-04T12:00:00Z";
const HOUR = 3_600_000;
const EMPTY = "No flagged entries this week.";

type Fields = Record<string, unknown>;
/** Counts the entries that the splits made, for their IDs. */
let seconds = 0;

/** A workspace with two people and two public projects, each with a task. */
async function office(t: TestContext, now = WEDNESDAY, timeZone = "UTC") {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(now) });
  const twin = await startTwin(t, { now, timeZone, decisions: "model" });
  const { clock, user } = twin;
  const ana = clock.userId;
  const ben = clock.state.users.find((member) => member.id !== ana)!
    .id as string;
  const asBen = clock.asUser(ben, {
    settings: clock.settings,
    scope: clock.scope,
  });

  const project = async (name: string) => {
    const made = await user("POST", "/projects", { name, isPublic: true });
    const projectId = made.body.id as string;
    const task = await user("POST", `/projects/${projectId}/tasks`, { name });
    return { projectId, taskId: task.body.id as string };
  };
  /** Ben's own requests, as a plain member. */
  const benSends = async (method: string, path: string, body?: Fields) => {
    const url = `${clock.backendUrl}/workspaces/${clock.workspaceId}${path}`;
    const response = await asBen.fetch(url, {
      method,
      headers: { "content-type": "application/json" },
      ...(body && { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  const saved = (reply: { status: number; body: { id: string } }) => {
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return reply.body.id;
  };

  return {
    ...twin,
    ana,
    ben,
    apollo: await project("Apollo"),
    borealis: await project("Borealis"),
    benSends,
    anaSaves: async (entry: Fields) =>
      saved(await user("POST", "/time-entries", entry)),
    benSaves: async (entry: Fields) =>
      saved(await benSends("POST", "/time-entries", entry)),
    entry: async (id: string) =>
      (await user("GET", `/time-entries/${id}`)).body as Fields,
    /** The names of the entry's tags, as a person sees them. */
    tags: async (id: string) => {
      const { body } = await user("GET", `/time-entries/${id}`);
      const all = (await user("GET", "/tags")).body as Fields[];
      return ((body.tagIds ?? []) as string[]).map(
        (tagId) => all.find((tag) => tag.id === tagId)?.name,
      );
    },
    /** The admin page as text: its first two paragraphs and one string for each listed entry. */
    page: async () => {
      const response = await clock.sendComponent("/components/flagged");
      assert.equal(response.status, 200);
      const html = (await response.text()).replace(/\s+/g, " ");
      const paragraphs = [...html.matchAll(/<p>(.*?)<\/p>/g)].map((found) =>
        found[1]!.trim(),
      );
      return {
        intro: paragraphs[0]!,
        note: paragraphs[1]!,
        rows: [...html.matchAll(/<li>(.*?)<\/li>/g)].map((row) => row[1]),
        empty: html.includes(EMPTY),
      };
    },
    /** Split an entry as Clockify does: the first part keeps the ID, the second is new. Returns the second ID. */
    split: async (id: string, cut: string) => {
      const first = clock.state.entries.find((entry) => entry.id === id)!;
      const { start, end } = first.timeInterval as {
        start: string;
        end?: string;
      };
      const second = `${++seconds}`.padStart(24, "b");
      clock.state.entries.push({
        ...structuredClone(first),
        id: second,
        timeInterval: { start: cut, end: end ?? null, duration: null },
      });
      first.timeInterval = { start, end: cut, duration: null };
      const send = async (event: string, entryId: string) => {
        const { taskId, tagIds, ...fields } = clock.state.entries.find(
          (entry) => entry.id === entryId,
        )!;
        const body = {
          ...fields,
          hourlyRate: null,
          costRate: null,
          customFieldValues: [],
          isLocked: false,
          task: null,
          tags: ((tagIds ?? []) as string[]).map((tagId) => ({ id: tagId })),
          // Only this event has the two IDs.
          ...(event === "TIME_ENTRY_SPLIT" && { taskId, tagIds }),
        };
        // Without this second, the requests of all deliveries fall into one rate limit window.
        await clock.advance(1_000);
        const response = await clock.sendWebhook(event, body);
        assert.ok(response.ok, `${event} answered ${response.status}`);
      };
      await send("TIME_ENTRY_UPDATED", id);
      if (end) await send("TIME_ENTRY_SPLIT", id);
      await send("NEW_TIME_ENTRY", second);
      if (!end) await send("TIME_ENTRY_SPLIT", id);
      return second;
    },
    moveTo: async (instant: string) => {
      await clock.advance(Date.parse(instant) - clock.now());
      t.mock.timers.setTime(Date.parse(instant));
    },
  };
}

test("each finished entry longer than ten hours gets the tag, whoever saved it on whatever project, and the page lists them longest first", async (t) => {
  const { apollo, borealis, ...at } = await office(t);
  const long = await at.anaSaves({
    ...apollo,
    description: "Release",
    start: "2026-11-02T08:00:00Z",
    end: "2026-11-02T19:30:00Z", // 11 h 30 min
  });
  const longest = await at.benSaves({
    ...borealis,
    description: "Night shift",
    start: "2026-11-03T18:15:00Z",
    end: "2026-11-04T07:20:00Z", // 13 h 05 min, across midnight
  });
  const short = await at.benSaves({
    ...apollo,
    description: "Review",
    start: "2026-11-02T09:00:00Z",
    end: "2026-11-02T17:00:00Z", // 8 h
  });

  assert.deepEqual(await at.tags(long), ["long-entry"]);
  assert.deepEqual(await at.tags(longest), ["long-entry"]);
  assert.deepEqual(await at.tags(short), []);
  const { intro, rows } = await at.page();
  assert.match(intro, /longer than 10 hours.* week of 2026-11-02 \(UTC\)/);
  assert.deepEqual(rows, [
    "Other User · 2026-11-03 18:15 UTC · 13 h 5 min",
    "Mock User · 2026-11-02 08:00 UTC · 11 h 30 min",
  ]);
});

test("two people of the same name keep their own entries, and a new name shows after that person's next entry", async (t) => {
  const { ana, ben, apollo, clock, ...at } = await office(t);
  const call = (userId: string, name: string) => {
    clock.state.users.find(({ id }) => id === userId)!.name = name;
  };
  call(ana, "Sam Lee");
  call(ben, "Sam Lee");
  await at.anaSaves({
    ...apollo,
    description: "Release",
    start: "2026-11-02T08:00:00Z",
    end: "2026-11-02T20:00:00Z",
  });
  await at.benSaves({
    ...apollo,
    description: "Night shift",
    start: "2026-11-03T08:00:00Z",
    end: "2026-11-03T19:00:00Z",
  });
  const rows = [
    "Sam Lee · 2026-11-02 08:00 UTC · 12 h 0 min",
    "Sam Lee · 2026-11-03 08:00 UTC · 11 h 0 min",
  ];
  assert.deepEqual((await at.page()).rows, rows);

  call(ben, "Sam Park");
  assert.deepEqual((await at.page()).rows, rows);
  // A short entry is enough: its webhook names Ben, and it is not listed itself.
  await at.benSaves({
    ...apollo,
    description: "Review",
    start: "2026-11-04T08:00:00Z",
    end: "2026-11-04T09:00:00Z",
  });
  assert.deepEqual((await at.page()).rows, [
    rows[0],
    "Sam Park · 2026-11-03 08:00 UTC · 11 h 0 min",
  ]);
});

test("an entry of exactly ten hours is not flagged, and one second more is", async (t) => {
  const { apollo, borealis, ...at } = await office(t);
  const exact = await at.anaSaves({
    ...apollo,
    description: "Exact",
    start: "2026-11-02T08:00:00Z",
    end: "2026-11-02T18:00:00Z",
  });
  const over = await at.benSaves({
    ...borealis,
    description: "Over",
    start: "2026-11-02T08:00:00Z",
    end: "2026-11-02T18:00:01Z",
  });
  assert.deepEqual(await at.tags(exact), []);
  assert.deepEqual(await at.tags(over), ["long-entry"]);
  assert.equal((await at.page()).rows.length, 1);
});

test("flagging keeps the entry's other tags and every other field, and uses the long-entry tag that is already there", async (t) => {
  const { apollo, ...at } = await office(t);
  const own = (await at.user("POST", "/tags", { name: "On call" })).body.id;
  const flag = (await at.user("POST", "/tags", { name: "long-entry" })).body.id;
  const id = await at.anaSaves({
    ...apollo,
    description: "Incident 7",
    billable: true,
    tagIds: [own],
    start: "2026-11-02T06:00:00Z",
    end: "2026-11-02T18:00:00Z",
  });
  const entry = await at.entry(id);
  assert.deepEqual(entry.tagIds, [own, flag]);
  assert.equal(entry.description, "Incident 7");
  assert.equal(entry.billable, true);
  assert.equal(entry.projectId, apollo.projectId);
  assert.equal(entry.taskId, apollo.taskId);
  const interval = entry.timeInterval as Fields;
  assert.equal(interval.start, "2026-11-02T06:00:00Z");
  assert.equal(interval.end, "2026-11-02T18:00:00Z");
});

test("the add-on never flags a running timer, and a timer that is stopped after more than ten hours is", async (t) => {
  const { ana, ben, apollo, borealis, ...at } = await office(t);
  const timer = {
    projectId: apollo.projectId,
    description: "Forgot to stop",
    start: "2026-11-04T00:30:00Z",
  };
  const anaTimer = await at.anaSaves(timer);
  const benTimer = await at.benSaves({
    ...borealis,
    description: "Stopped in time",
    start: "2026-11-04T09:00:00Z",
  });
  // An edit while it runs, 11 h 30 min after the start.
  const edited = await at.user("PUT", `/time-entries/${anaTimer}`, {
    ...timer,
    description: "Still running",
  });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  assert.deepEqual(await at.tags(anaTimer), []);
  assert.equal((await at.page()).empty, true);

  const end = { end: WEDNESDAY };
  const stopped = [
    await at.user("PATCH", `/user/${ana}/time-entries`, end),
    await at.benSends("PATCH", `/user/${ben}/time-entries`, end),
  ];
  assert.deepEqual(
    stopped.map((reply) => reply.status),
    [200, 200],
  );
  await at.clock.advance(0);
  assert.deepEqual(await at.tags(anaTimer), ["long-entry"]);
  assert.deepEqual(await at.tags(benTimer), []);
  assert.deepEqual((await at.page()).rows, [
    "Mock User · 2026-11-04 00:30 UTC · 11 h 30 min",
  ]);
});

test("an entry belongs to the UTC week in which it starts, and its length is the time that passed, also for a user in New York when the clocks change", async (t) => {
  const { apollo, borealis, ...at } = await office(
    t,
    "2026-11-01T23:00:00Z", // Sunday
    "America/New_York",
  );
  // Saturday 21:00 to Sunday 07:00 on Ana's clock. It reads ten hours, but the clocks went back: 11 h.
  // It also crosses the end of October.
  const clocks = await at.anaSaves({
    ...apollo,
    description: "Clocks go back",
    start: "2026-11-01T01:00:00Z",
    end: "2026-11-01T12:00:00Z",
  });
  // From Sunday into Monday, UTC.
  const overnight = await at.benSaves({
    ...borealis,
    description: "Into Monday",
    start: "2026-11-01T22:00:00Z",
    end: "2026-11-02T09:30:00Z",
  });
  // Still Sunday 23:30 for Ana, but Monday 04:30 in UTC.
  const monday = await at.anaSaves({
    ...apollo,
    description: "Late Sunday in New York",
    start: "2026-11-02T04:30:00Z",
    end: "2026-11-02T15:00:00Z",
  });
  for (const id of [clocks, overnight, monday])
    assert.deepEqual(await at.tags(id), ["long-entry"]);

  const sunday = await at.page();
  assert.match(sunday.intro, /week of 2026-10-26 \(UTC\)/);
  assert.deepEqual(sunday.rows, [
    "Other User · 2026-11-01 22:00 UTC · 11 h 30 min",
    "Mock User · 2026-11-01 01:00 UTC · 11 h 0 min",
  ]);

  await at.moveTo("2026-11-02T00:00:00Z");
  const next = await at.page();
  assert.match(next.intro, /week of 2026-11-02 \(UTC\)/);
  assert.deepEqual(next.rows, [
    "Mock User · 2026-11-02 04:30 UTC · 10 h 30 min",
  ]);
});

test("an edit decides again: a shortened entry loses the tag and its row, a lengthened one gets both, and one moved to last week leaves the page", async (t) => {
  const { apollo, borealis, ...at } = await office(t);
  const own = (await at.user("POST", "/tags", { name: "On call" })).body.id;
  const start = "2026-11-03T07:00:00Z";
  const first = { projectId: apollo.projectId, description: "First", start };
  const second = { ...borealis, description: "Second", tagIds: [own], start };
  const a = await at.anaSaves({ ...first, end: "2026-11-03T19:00:00Z" });
  const b = await at.benSaves({ ...second, end: "2026-11-03T09:00:00Z" });
  const edit = async (
    reply: Promise<{ status: number; body: unknown }>,
  ): Promise<void> => {
    const { status, body } = await reply;
    assert.equal(status, 200, JSON.stringify(body));
    // A person does not edit twice in one second; the emulator counts requests against Clockify's rate limit.
    await at.clock.advance(60_000);
  };
  const anaEdits = (entry: Fields) =>
    edit(at.user("PUT", `/time-entries/${a}`, { ...first, ...entry }));
  const benEdits = (entry: Fields) =>
    edit(at.benSends("PUT", `/time-entries/${b}`, { ...second, ...entry }));

  const { tagIds } = await at.entry(a);
  await anaEdits({ tagIds, end: "2026-11-03T16:59:00Z" });
  await benEdits({ end: "2026-11-03T18:10:00Z" });
  await benEdits({ end: "2026-11-03T18:40:00Z" });
  assert.deepEqual(await at.tags(a), []);
  assert.deepEqual(await at.tags(b), ["On call", "long-entry"]);
  assert.deepEqual((await at.page()).rows, [
    "Other User · 2026-11-03 07:00 UTC · 11 h 40 min",
  ]);

  // A person who saves a long entry without its tags does not remove the flag.
  await anaEdits({ end: "2026-11-03T19:00:00Z" });
  await anaEdits({ tagIds: [], end: "2026-11-03T19:00:00Z" });
  assert.deepEqual(await at.tags(a), ["long-entry"]);
  await benEdits({
    start: "2026-10-27T07:00:00Z",
    end: "2026-10-27T18:10:00Z",
  });
  assert.deepEqual(await at.tags(b), ["On call", "long-entry"]);
  assert.deepEqual((await at.page()).rows, [
    "Mock User · 2026-11-03 07:00 UTC · 12 h 0 min",
  ]);
});

test("a deleted entry leaves the page, and comes back when it is restored", async (t) => {
  const { apollo, borealis, ...at } = await office(t);
  const times = { start: "2026-11-03T06:00:00Z", end: "2026-11-03T17:00:00Z" };
  await at.anaSaves({ ...apollo, description: "Kept", ...times });
  const gone = await at.benSaves({
    ...borealis,
    description: "Gone",
    ...times,
  });
  assert.equal((await at.page()).rows.length, 2);

  const reply = await at.benSends("DELETE", `/time-entries/${gone}`);
  assert.equal(reply.status, 204);
  const kept = "Mock User · 2026-11-03 06:00 UTC · 11 h 0 min";
  assert.deepEqual((await at.page()).rows, [kept]);

  await at.clock.act("timeEntries.restore", { timeEntryId: gone });
  await at.clock.advance(0);
  assert.deepEqual((await at.page()).rows.sort(), [
    kept,
    "Other User · 2026-11-03 06:00 UTC · 11 h 0 min",
  ]);
});

test("a new entry that Clockify does not show yet is flagged", async (t) => {
  // After five answers the delivery fails, and Clockify sends it again a minute later.
  for (const [status, remaining, delivery] of [
    [404, 1, "SUCCEEDED"],
    [400, 1, "SUCCEEDED"],
    [404, 5, "RETRYING"],
  ] as const) {
    const { apollo, ...at } = await office(t);
    at.clock.inject({
      kind: "not-visible",
      resource: "timeEntries",
      status,
      remaining,
      caller: "addon",
    });
    const id = await at.anaSaves({
      ...apollo,
      description: "Work",
      start: "2026-11-03T06:00:00Z",
      end: "2026-11-03T18:00:00Z",
    });
    assert.equal(at.clock.clearFaults(), 0, "The add-on did not meet it.");
    const created = at.clock.events.find(
      ({ eventType }) => eventType === "NEW_TIME_ENTRY",
    );
    assert.equal(created?.status, delivery);
    if (delivery === "RETRYING") await at.clock.advance(60_000);
    const told = `${remaining} times ${status}`;
    assert.deepEqual(await at.tags(id), ["long-entry"], told);
    assert.deepEqual((await at.page()).rows, [
      "Mock User · 2026-11-03 06:00 UTC · 12 h 0 min",
    ]);
    t.mock.timers.reset();
  }
});

test("a deletion that arrives again after the entry was restored keeps its row", async (t) => {
  const { apollo, ...at } = await office(t);
  const id = await at.anaSaves({
    ...apollo,
    description: "Work",
    start: "2026-11-03T06:00:00Z",
    end: "2026-11-03T18:00:00Z",
  });
  const reply = await at.user("DELETE", `/time-entries/${id}`);
  assert.equal(reply.status, 204);
  assert.equal((await at.page()).empty, true);
  const deleted = at.clock.events.at(-1)!;
  assert.equal(deleted.eventType, "TIME_ENTRY_DELETED");
  await at.clock.act("timeEntries.restore", { timeEntryId: id });
  const again = await at.clock.sendWebhook(
    "TIME_ENTRY_DELETED",
    JSON.parse(deleted.requestBody) as object,
  );
  assert.ok(again.ok);
  assert.deepEqual(await at.tags(id), ["long-entry"]);
  assert.deepEqual((await at.page()).rows, [
    "Mock User · 2026-11-03 06:00 UTC · 12 h 0 min",
  ]);
});

test("a late deletion that Clockify does not let the add-on check keeps the row", async (t) => {
  const { apollo, ...at } = await office(t);
  const id = await at.anaSaves({
    ...apollo,
    description: "Work",
    start: "2026-11-03T06:00:00Z",
    end: "2026-11-03T18:00:00Z",
  });
  assert.equal((await at.user("DELETE", `/time-entries/${id}`)).status, 204);
  const deleted = at.clock.events.at(-1)!;
  await at.clock.act("timeEntries.restore", { timeEntryId: id });
  await at.clock.advance(0);
  // Clockify answers 401 to the add-on's read, or fails. Neither says that the entry is gone.
  for (const kind of ["expired-token", "server-error"] as const) {
    at.clock.inject({
      kind,
      operation: "timeEntries.get",
      remaining: 100,
      caller: "addon",
    });
    const answer = await at.clock.sendWebhook(
      "TIME_ENTRY_DELETED",
      JSON.parse(deleted.requestBody) as object,
    );
    at.clock.clearFaults();
    assert.equal(answer.status, 500, kind);
    assert.deepEqual(
      (await at.page()).rows,
      ["Mock User · 2026-11-03 06:00 UTC · 12 h 0 min"],
      kind,
    );
  }
});

test("an entry that became short leaves the page, also when Clockify refuses to take off its only tag", async (t) => {
  const { apollo, ...at } = await office(t);
  const start = "2026-11-03T06:00:00Z";
  const work = { ...apollo, description: "Work", start };
  const id = await at.anaSaves({ ...work, end: "2026-11-03T18:00:00Z" });
  assert.equal((await at.page()).rows.length, 1);
  at.clock.configure({ settings: { forceTags: true } });
  const { tagIds } = await at.entry(id);
  const two = { ...work, tagIds, end: "2026-11-03T08:00:00Z" };
  const edited = await at.user("PUT", `/time-entries/${id}`, two);
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  await at.clock.advance(HOUR);
  assert.deepEqual(await at.tags(id), ["long-entry"]);
  assert.equal((await at.page()).empty, true);
});

test("a long entry is not listed with its old length while Clockify does not save its tag", async (t) => {
  const { apollo, ...at } = await office(t);
  const start = "2026-11-03T06:00:00Z";
  const work = { ...apollo, description: "Work", start };
  const id = await at.anaSaves({ ...work, end: "2026-11-03T18:00:00Z" });
  at.clock.inject({
    kind: "before-write",
    operation: "timeEntries.update",
    caller: "addon",
    remaining: 1,
  });
  const fourteen = { ...work, tagIds: [], end: "2026-11-03T20:00:00Z" };
  const edited = await at.user("PUT", `/time-entries/${id}`, fourteen);
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  assert.equal(at.clock.clearFaults(), 0, "The add-on did not meet it.");
  assert.deepEqual(await at.tags(id), []);
  assert.equal((await at.page()).empty, true);
  // Clockify sends the webhook again.
  await at.clock.advance(HOUR);
  assert.deepEqual(await at.tags(id), ["long-entry"]);
  assert.deepEqual((await at.page()).rows, [
    "Mock User · 2026-11-03 06:00 UTC · 14 h 0 min",
  ]);
});

test("an entry of exactly a fractional threshold is not flagged", async (t) => {
  const { apollo, ...at } = await office(t);
  const answer = await at.clock.sendLifecycle("SETTINGS_UPDATED", {
    settings: [{ id: "thresholdHours", name: "Hours", value: 8.7 }],
  });
  assert.ok(answer.ok);
  // 8.7 hours are 8 h 42 min.
  const start = "2026-11-03T06:00:00Z";
  const work = { ...apollo, description: "Work", start };
  const exact = await at.anaSaves({ ...work, end: "2026-11-03T14:42:00Z" });
  const over = await at.benSaves({ ...work, end: "2026-11-03T14:42:01Z" });
  assert.deepEqual(await at.tags(exact), []);
  assert.deepEqual(await at.tags(over), ["long-entry"]);
});

test("an entry that a split makes short is no longer flagged", async (t) => {
  const { apollo, ...at } = await office(t);
  const id = await at.anaSaves({
    ...apollo,
    description: "Two jobs",
    start: "2026-11-03T06:00:00Z",
    end: "2026-11-03T18:00:00Z",
  });
  assert.deepEqual(await at.tags(id), ["long-entry"]);
  await at.split(id, "2026-11-03T12:00:00Z");
  assert.deepEqual(await at.tags(id), []);
  assert.equal((await at.page()).empty, true);
});

test("both parts of a split are judged by their own length, as Clockify reports them", async (t) => {
  const { apollo, ...at } = await office(t);
  const split = async (start: string, cut: string, end: string) => {
    const id = await at.anaSaves({
      ...apollo,
      description: "Two jobs",
      start,
      end,
    });
    return [id, await at.split(id, cut)];
  };
  // 11 h and 2 h: the second part starts with the tag of the whole entry and loses it.
  const [long, rest] = await split(
    "2026-11-02T00:00:00Z",
    "2026-11-02T11:00:00Z",
    "2026-11-02T13:00:00Z",
  );
  assert.deepEqual(await at.tags(long!), ["long-entry"]);
  assert.deepEqual(await at.tags(rest!), []);
  // 2 h and 11 h: only the second part is long, and the page lists it.
  const [first, later] = await split(
    "2026-11-03T00:00:00Z",
    "2026-11-03T02:00:00Z",
    "2026-11-03T13:00:00Z",
  );
  assert.deepEqual(await at.tags(first!), []);
  assert.deepEqual(await at.tags(later!), ["long-entry"]);
  assert.deepEqual(
    (await at.page()).rows.map((row) => row!.split(" · ")[1]).sort(),
    ["2026-11-02 00:00 UTC", "2026-11-03 02:00 UTC"],
  );
});

test("a split of a running timer flags the finished part and not the part that still runs", async (t) => {
  const { apollo, ...at } = await office(t);
  const id = await at.anaSaves({
    ...apollo,
    description: "Night",
    start: "2026-11-03T20:00:00Z",
  });
  const running = await at.split(id, "2026-11-04T07:00:00Z"); // 11 h
  assert.deepEqual(await at.tags(id), ["long-entry"]);
  assert.deepEqual(await at.tags(running), []);
  assert.equal((await at.page()).rows.length, 1);
});

test("a repeated or late webhook changes nothing: the entry as it is now decides", async (t) => {
  const { apollo, borealis, ...at } = await office(t);
  /** What Clockify sent for the last such event, to send it again. */
  const last = (event: string) => {
    const sent = at.clock.events.filter((one) => one.eventType === event);
    return JSON.parse(sent.at(-1)!.requestBody) as Fields;
  };
  const send = async (event: string, payload: Fields) => {
    const response = await at.clock.sendWebhook(event, payload);
    assert.ok(response.ok, `${event} answered ${response.status}`);
  };
  const work = {
    projectId: apollo.projectId,
    description: "Work",
    start: "2026-11-03T06:00:00Z",
  };
  const edit = async (id: string, end: string) => {
    const reply = await at.user("PUT", `/time-entries/${id}`, { ...work, end });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
  };
  const id = await at.anaSaves({ ...work, end: "2026-11-03T18:00:00Z" });
  const created = last("NEW_TIME_ENTRY");
  await send("NEW_TIME_ENTRY", created);
  await send("NEW_TIME_ENTRY", created);
  assert.deepEqual(await at.tags(id), ["long-entry"]);
  const row = "Mock User · 2026-11-03 06:00 UTC · 12 h 0 min";
  assert.deepEqual((await at.page()).rows, [row]);

  // The creation (12 h) arrives after the edit to two hours.
  await edit(id, "2026-11-03T08:00:00Z");
  const shortened = last("TIME_ENTRY_UPDATED");
  await send("NEW_TIME_ENTRY", created);
  assert.deepEqual(await at.tags(id), []);
  assert.equal((await at.page()).empty, true);

  // The edit to two hours arrives after the edit back to twelve.
  await edit(id, "2026-11-03T18:00:00Z");
  await send("TIME_ENTRY_UPDATED", shortened);
  assert.deepEqual(await at.tags(id), ["long-entry"]);
  assert.deepEqual((await at.page()).rows, [row]);

  // The creation arrives after the deletion.
  const gone = await at.benSaves({
    ...work,
    ...borealis,
    end: "2026-11-03T18:00:00Z",
  });
  const beforeDelete = last("NEW_TIME_ENTRY");
  assert.equal(beforeDelete.id, gone);
  await at.benSends("DELETE", `/time-entries/${gone}`);
  // The emulator has no recording of a read of a deleted entry, so the delivery may be refused here.
  await at.clock.sendWebhook("NEW_TIME_ENTRY", beforeDelete);
  assert.deepEqual((await at.page()).rows, [row]);
});

test("a new threshold decides for each entry when it is next saved, and until then the entry keeps its flag, as the page says", async (t) => {
  const { apollo, borealis, ...at } = await office(t);
  const start = "2026-11-03T06:00:00Z";
  const eleven = { start, end: "2026-11-03T17:00:00Z" };
  const work = {
    projectId: apollo.projectId,
    description: "Before",
    ...eleven,
  };
  const before = await at.anaSaves(work);
  const answer = await at.clock.sendLifecycle("SETTINGS_UPDATED", {
    settings: [{ id: "thresholdHours", name: "Hours", value: 12 }],
  });
  assert.ok(answer.ok);

  const after = await at.benSaves({
    ...borealis,
    description: "After",
    ...eleven,
  });
  const long = await at.benSaves({
    ...borealis,
    description: "Long",
    start,
    end: "2026-11-03T18:30:00Z",
  });
  assert.deepEqual(await at.tags(after), []);
  assert.deepEqual(await at.tags(long), ["long-entry"]);
  assert.deepEqual(await at.tags(before), ["long-entry"]);
  const longRow = "Other User · 2026-11-03 06:00 UTC · 12 h 30 min";
  const { intro, note, rows } = await at.page();
  assert.match(intro, /longer than 12 hours/);
  assert.match(note, /new threshold decides .* when it is next saved/);
  assert.deepEqual(rows, [
    longRow,
    "Mock User · 2026-11-03 06:00 UTC · 11 h 0 min",
  ]);

  const saved = await at.user("PUT", `/time-entries/${before}`, work);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual(await at.tags(before), []);
  assert.deepEqual((await at.page()).rows, [longRow]);
});

test("a threshold of seven and a half hours flags an entry that is one second longer, and not one that is as long", async (t) => {
  const { apollo, ...at } = await office(t);
  const answer = await at.clock.sendLifecycle("SETTINGS_UPDATED", {
    settings: [{ id: "thresholdHours", name: "Hours", value: 7.5 }],
  });
  assert.ok(answer.ok);
  const start = "2026-11-03T06:00:00Z";
  const save = (end: string) => at.anaSaves({ ...apollo, start, end });
  const equal = await save("2026-11-03T13:30:00Z");
  const longer = await save("2026-11-03T13:30:01Z");
  assert.deepEqual(await at.tags(equal), []);
  assert.deepEqual(await at.tags(longer), ["long-entry"]);
  assert.match((await at.page()).intro, /longer than 7\.5 hours/);
});

test("without a threshold nothing is flagged, as the page says, and a flagged entry keeps its tag until it is next saved", async (t) => {
  const { apollo, borealis, ...at } = await office(t);
  const start = "2026-11-03T06:00:00Z";
  const work = {
    projectId: apollo.projectId,
    description: "Before",
    start,
    end: "2026-11-03T17:00:00Z",
  };
  const before = await at.anaSaves(work);
  // Clockify's settings form sends 0 for a field that an admin empties.
  const answer = await at.clock.sendLifecycle("SETTINGS_UPDATED", {
    settings: [{ id: "thresholdHours", name: "Hours", value: 0 }],
  });
  assert.ok(answer.ok);

  const after = await at.benSaves({
    ...borealis,
    description: "After",
    start,
    end: "2026-11-04T08:00:00Z", // 26 h
  });
  assert.deepEqual(await at.tags(after), []);
  assert.deepEqual(await at.tags(before), ["long-entry"]);
  const { intro, note, rows } = await at.page();
  assert.match(intro, /^No threshold is set, so nothing is flagged\./);
  assert.match(note, /Until then, the entry keeps the flag it has\./);
  assert.deepEqual(rows, ["Mock User · 2026-11-03 06:00 UTC · 11 h 0 min"]);

  const saved = await at.user("PUT", `/time-entries/${before}`, work);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual(await at.tags(before), []);
  assert.equal((await at.page()).empty, true);
});

test("only admins open the page: a member gets no entry, and neither does a caller without a token", async (t) => {
  const { apollo, ...at } = await office(t);
  await at.anaSaves({
    ...apollo,
    description: "Long",
    start: "2026-11-03T06:00:00Z",
    end: "2026-11-03T18:00:00Z",
  });
  const open = async (role: "member" | "admin") => {
    const reply = await at.clock.sendComponent("/components/flagged", { role });
    return {
      status: reply.status,
      listed: (await reply.text()).includes("Mock User"),
    };
  };
  assert.deepEqual(await open("admin"), { status: 200, listed: true });
  assert.deepEqual(await open("member"), { status: 403, listed: false });
  assert.equal((await at.anonymous("/components/flagged")).status, 401);
});

test("when Clockify fails for a moment, two people's entries are flagged at the next delivery with the same tag", async (t) => {
  const { apollo, borealis, ...at } = await office(t);
  at.clock.inject({ kind: "server-error", remaining: 2, caller: "addon" });
  const times = { start: "2026-11-03T06:00:00Z", end: "2026-11-03T18:00:00Z" };
  const ids = await Promise.all([
    at.anaSaves({ ...apollo, description: "One", ...times }),
    at.benSaves({ ...borealis, description: "Two", ...times }),
  ]);
  await at.clock.advance(HOUR);
  for (const id of ids) assert.deepEqual(await at.tags(id), ["long-entry"]);
  const [one, two] = await Promise.all(ids.map((id) => at.entry(id)));
  assert.deepEqual(one!.tagIds, two!.tagIds);
  assert.equal((await at.page()).rows.length, 2);
});
