/**
 * Acceptance tests of the README's promises. Each reads the number that an admin sees in the sidebar. The expected
 * values are added up by hand from the entries in the test.
 *
 * The emulator starts with one finished entry of one hour for each of two people, "Mock User" (the owner) and
 * "Other User". Both are older than the installation, so no webhook reports them.
 */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { startTwin } from "./twin.js";

// Monday 07:00 in New York, the day after its clocks went back.
const now = "2026-11-02T12:00:00Z";
const hourMs = 3_600_000;
const otherUser = "0000000000000000000000b2";
const joinedProject = "000000000000000000000a01";
const publicProject = "000000000000000000000a03";

function entry(start: string, end?: string, projectId = publicProject) {
  return {
    start,
    ...(end && { end }),
    projectId,
    description: "Work",
    billable: false,
    tagIds: [],
  };
}

type Twin = Awaited<ReturnType<typeof startTwin>>;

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

async function start(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(now) });
  const twin = await startTwin(t, {
    now,
    timeZone: "America/New_York",
    decisions: "model",
  });
  const { clock, app } = twin;
  const other = clock.asUser(otherUser, {
    settings: clock.settings,
    scope: clock.scope,
  });

  /** Save as the owner, and fail the test at once when the emulator refuses. */
  async function save(method: string, path: string, body?: unknown) {
    const reply = await twin.user(method, path, body);
    assert.ok(reply.status < 300, method + ": " + JSON.stringify(reply.body));
    return reply.body as { id: string };
  }
  async function saveAsOther(method: string, path: string, body: unknown) {
    const reply = await other.fetch(
      clock.backendUrl + "/workspaces/" + clock.workspaceId + path,
      {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    assert.ok(reply.ok, method + ": " + reply.status);
    return (await reply.json()) as { id: string };
  }
  /** What the sidebar says, such as "2 entries, 2.00 hours". */
  async function sidebar() {
    const reply = await clock.sendComponent("/components/ledger");
    assert.equal(reply.status, 200);
    const text = await reply.text();
    const found = /(\d+) finished entr\w+, ([\d.]+) hours/.exec(text);
    assert.ok(found, text);
    return `${found[1]} entries, ${found[2]} hours`;
  }
  /** Run the jobs that are due and return how each ended. */
  async function runDueJobs() {
    const ends: string[] = [];
    for (const job of await app.runSchedules())
      ends.push(
        job.status === "started" ? (await job.completion).status : job.reason,
      );
    return ends;
  }
  async function nextHour() {
    t.mock.timers.setTime(Date.now() + hourMs);
    await clock.advance(hourMs);
    return runDueJobs();
  }
  /** The body of the newest webhook of this kind, to deliver it again. */
  function delivered(event: string) {
    const sent = clock.events.filter((row) => row.eventType === event).at(-1);
    assert.ok(sent, "No webhook " + event);
    return JSON.parse(sent.requestBody) as Record<string, unknown>;
  }
  return {
    ...twin,
    save,
    saveAsOther,
    sidebar,
    runDueJobs,
    nextHour,
    delivered,
  };
}

test("The sidebar totals the time of all people and projects, also across midnight, a month's end and a clock change", async (t) => {
  const { save, saveAsOther, sidebar, runDueJobs } = await start(t);
  assert.equal(await sidebar(), "0 entries, 0.00 hours");
  // 31 October 23:30 to 1 November 01:30 in New York, with the repeated hour between them: 3 hours.
  await save(
    "POST",
    "/time-entries",
    entry("2026-11-01T03:30:00Z", "2026-11-01T06:30:00Z", joinedProject),
  );
  await saveAsOther(
    "POST",
    "/time-entries",
    entry("2026-10-31T23:40:00Z", "2026-11-01T00:25:00Z"),
  );
  assert.equal(await sidebar(), "2 entries, 3.75 hours");
  // The hourly job adds the two entries of one hour from before the installation.
  assert.deepEqual(await runDueJobs(), ["succeeded"]);
  assert.equal(await sidebar(), "4 entries, 5.75 hours");
});

test("The hours are rounded once, from the sum of the seconds", async (t) => {
  const { save, sidebar } = await start(t);
  // 3 x 20 s = 60 s = 0.0167 hours. Rounded one by one, they would show 0.03 (up) or 0.05 (whole minutes).
  for (const minute of ["10", "11", "12"])
    await save(
      "POST",
      "/time-entries",
      entry(`2026-11-02T10:${minute}:00Z`, `2026-11-02T10:${minute}:20Z`),
    );
  assert.equal(await sidebar(), "3 entries, 0.02 hours");
});

test("Each edit moves the total, also an edit back to an earlier length", async (t) => {
  const { save, saveAsOther, sidebar } = await start(t);
  await saveAsOther(
    "POST",
    "/time-entries",
    entry("2026-11-02T08:00:00Z", "2026-11-02T08:30:00Z"),
  );
  const { id } = await save(
    "POST",
    "/time-entries",
    entry("2026-11-02T08:00:00Z", "2026-11-02T11:00:00Z"),
  );
  assert.equal(await sidebar(), "2 entries, 3.50 hours");
  for (const [end, total] of [
    ["09", "1.50"],
    ["10", "2.50"],
    ["09", "1.50"],
    ["10", "2.50"],
  ] as const) {
    await save(
      "PUT",
      "/time-entries/" + id,
      entry("2026-11-02T08:00:00Z", `2026-11-02T${end}:00:00Z`),
    );
    assert.equal(await sidebar(), `2 entries, ${total} hours`);
  }
});

test("A deleted entry leaves the ledger, and the other entries stay", async (t) => {
  const { save, saveAsOther, sidebar, runDueJobs } = await start(t);
  const { id } = await save(
    "POST",
    "/time-entries",
    entry("2026-11-02T08:00:00Z", "2026-11-02T10:00:00Z"),
  );
  await saveAsOther(
    "POST",
    "/time-entries",
    entry("2026-11-02T08:00:00Z", "2026-11-02T08:30:00Z"),
  );
  assert.equal(await sidebar(), "2 entries, 2.50 hours");
  await save("DELETE", "/time-entries/" + id);
  assert.equal(await sidebar(), "1 entries, 0.50 hours");
  await runDueJobs();
  assert.equal(await sidebar(), "3 entries, 2.50 hours");
});

test("A running timer does not count until it is stopped", async (t) => {
  const { clock, save, sidebar, runDueJobs, nextHour } = await start(t);
  await save("POST", "/time-entries", entry("2026-11-02T11:30:00Z"));
  assert.equal(await sidebar(), "0 entries, 0.00 hours");
  await runDueJobs();
  assert.equal(await sidebar(), "2 entries, 2.00 hours");
  await save("PATCH", `/user/${clock.userId}/time-entries`, {
    end: "2026-11-02T11:45:00Z",
  });
  await clock.advance(0);
  assert.equal(await sidebar(), "3 entries, 2.25 hours");
  // The hour is not over, so no job has run since.
  assert.deepEqual(await runDueJobs(), ["not-due"]);
  assert.deepEqual(await nextHour(), ["succeeded"]);
  assert.equal(await sidebar(), "3 entries, 2.25 hours");
});

test("A restored entry counts again, also when its deletion arrives once more", async (t) => {
  const { clock, save, sidebar, delivered } = await start(t);
  const { id } = await save(
    "POST",
    "/time-entries",
    entry("2026-11-02T08:00:00Z", "2026-11-02T10:00:00Z"),
  );
  // The second round sends the same bodies as the first.
  for (let round = 0; round < 2; round++) {
    await save("DELETE", "/time-entries/" + id);
    assert.equal(await sidebar(), "0 entries, 0.00 hours");
    await clock.act("timeEntries.restore", { timeEntryId: id });
    await clock.advance(0);
    assert.equal(await sidebar(), "1 entries, 2.00 hours");
  }
  const deleted = delivered("TIME_ENTRY_DELETED");
  assert.ok((await clock.sendWebhook("TIME_ENTRY_DELETED", deleted)).ok);
  assert.equal(await sidebar(), "1 entries, 2.00 hours");
});

test("A late deletion that Clockify does not let the add-on check leaves the entry in the ledger", async (t) => {
  const { clock, save, sidebar, delivered } = await start(t);
  const { id } = await save(
    "POST",
    "/time-entries",
    entry("2026-11-02T08:00:00Z", "2026-11-02T10:00:00Z"),
  );
  await save("DELETE", "/time-entries/" + id);
  const deleted = delivered("TIME_ENTRY_DELETED");
  await clock.act("timeEntries.restore", { timeEntryId: id });
  await clock.advance(0);
  // Clockify answers 401 to the add-on's read, or fails. Neither says that the entry is gone.
  for (const kind of ["expired-token", "server-error"] as const) {
    clock.inject({
      kind,
      operation: "timeEntries.get",
      remaining: 100,
      caller: "addon",
    });
    const answer = await clock.sendWebhook("TIME_ENTRY_DELETED", deleted);
    clock.clearFaults();
    assert.equal(answer.status, 500, kind);
    assert.equal(await sidebar(), "1 entries, 2.00 hours", kind);
  }
});

test("A split corrects the first part and adds the new part, before the hourly job", async (t) => {
  const { clock, save, sidebar, runDueJobs } = await start(t);
  const { id } = await save(
    "POST",
    "/time-entries",
    entry("2026-11-02T08:00:00Z", "2026-11-02T10:00:00Z"),
  );
  await split(clock, id, "2026-11-02T08:30:00Z");
  assert.equal(await sidebar(), "2 entries, 2.00 hours");
  // Two entries of one hour from before the installation.
  assert.deepEqual(await runDueJobs(), ["succeeded"]);
  assert.equal(await sidebar(), "4 entries, 4.00 hours");
});

test("A new entry that Clockify does not show yet joins the ledger with its webhook, or else with the hourly job", async (t) => {
  for (const status of [404, 400] as const) {
    const { clock, save, sidebar } = await start(t);
    clock.inject({
      kind: "not-visible",
      resource: "timeEntries",
      status,
      remaining: 1,
      caller: "addon",
    });
    await save(
      "POST",
      "/time-entries",
      entry("2026-11-02T08:00:00Z", "2026-11-02T10:00:00Z"),
    );
    assert.equal(clock.clearFaults(), 0, "The add-on did not meet the fault.");
    assert.equal(await sidebar(), "1 entries, 2.00 hours", String(status));
    t.mock.timers.reset();
  }
  // Clockify does not show the entry for all five reads of the delivery, so it sends the delivery again a minute later.
  // The job can run before that.
  for (const next of ["webhook", "job"] as const) {
    const { clock, save, sidebar, runDueJobs } = await start(t);
    clock.inject({
      kind: "not-visible",
      resource: "timeEntries",
      remaining: 5,
      caller: "addon",
    });
    await save(
      "POST",
      "/time-entries",
      entry("2026-11-02T08:00:00Z", "2026-11-02T10:00:00Z"),
    );
    assert.equal(clock.clearFaults(), 0);
    assert.equal(await sidebar(), "0 entries, 0.00 hours");
    if (next === "webhook") {
      await clock.advance(60_000);
      assert.equal(await sidebar(), "1 entries, 2.00 hours");
    }
    assert.deepEqual(await runDueJobs(), ["succeeded"]);
    assert.equal(await sidebar(), "3 entries, 4.00 hours");
    t.mock.timers.reset();
  }
});

test("A repeated delivery counts once", async (t) => {
  const { clock, save, sidebar, delivered } = await start(t);
  const { id } = await save(
    "POST",
    "/time-entries",
    entry("2026-11-02T08:00:00Z", "2026-11-02T10:00:00Z"),
  );
  const created = delivered("NEW_TIME_ENTRY");
  for (let i = 0; i < 2; i++)
    assert.ok((await clock.sendWebhook("NEW_TIME_ENTRY", created)).ok);
  assert.equal(await sidebar(), "1 entries, 2.00 hours");
  await save("DELETE", "/time-entries/" + id);
  const deleted = delivered("TIME_ENTRY_DELETED");
  assert.ok((await clock.sendWebhook("TIME_ENTRY_DELETED", deleted)).ok);
  assert.equal(await sidebar(), "0 entries, 0.00 hours");
});

test("A late delivery of an older version does not undo an edit or bring a deleted entry back", async (t) => {
  const { clock, save, sidebar, runDueJobs, nextHour, delivered } =
    await start(t);
  await runDueJobs();
  const edited = await save(
    "POST",
    "/time-entries",
    entry("2026-11-02T08:00:00Z", "2026-11-02T10:00:00Z"),
  );
  const first = delivered("NEW_TIME_ENTRY");
  await save(
    "PUT",
    "/time-entries/" + edited.id,
    entry("2026-11-02T08:00:00Z", "2026-11-02T08:30:00Z"),
  );
  const removed = await save(
    "POST",
    "/time-entries",
    entry("2026-11-02T10:00:00Z", "2026-11-02T11:00:00Z"),
  );
  const second = delivered("NEW_TIME_ENTRY");
  // No recording shows a read of an entry after DELETE, so the emulator refuses it. It has the recorded answer for an
  // unknown ID: take the entry away and send the delete that Clockify would send.
  const { entries } = clock.state;
  entries.splice(
    entries.findIndex((row) => row.id === removed.id),
    1,
  );
  assert.ok((await clock.sendWebhook("TIME_ENTRY_DELETED", second)).ok);
  assert.equal(await sidebar(), "3 entries, 2.50 hours");
  // Older versions of both entries arrive after the edit and after the deletion.
  for (const late of [first, second]) {
    const body = { ...late, description: "An older version" };
    assert.ok((await clock.sendWebhook("TIME_ENTRY_UPDATED", body)).ok);
    assert.equal(await sidebar(), "3 entries, 2.50 hours");
  }
  assert.deepEqual(await nextHour(), ["succeeded"]);
  assert.equal(await sidebar(), "3 entries, 2.50 hours");
});

test("Entries shorter than the minimum stay out of the ledger, and entries of exactly the minimum stay in", async (t) => {
  const { clock, save, sidebar, nextHour, runDueJobs } = await start(t);
  await runDueJobs();
  const setMinimum = async (value: number) => {
    const settings = [
      { id: "minimumMinutes", name: "Shortest entry to keep", value },
    ];
    assert.ok((await clock.sendLifecycle("SETTINGS_UPDATED", { settings })).ok);
  };
  await setMinimum(30);
  await save(
    "POST",
    "/time-entries",
    entry("2026-11-02T08:00:00Z", "2026-11-02T08:29:59Z"),
  );
  assert.equal(await sidebar(), "2 entries, 2.00 hours");
  const { id } = await save(
    "POST",
    "/time-entries",
    entry("2026-11-02T09:00:00Z", "2026-11-02T09:30:00Z"),
  );
  assert.equal(await sidebar(), "3 entries, 2.50 hours");
  await save(
    "PUT",
    "/time-entries/" + id,
    entry("2026-11-02T09:00:00Z", "2026-11-02T09:15:00Z"),
  );
  assert.equal(await sidebar(), "2 entries, 2.00 hours");
  // A new minimum reaches the stored entries with the next hourly job: 1 h + 1 h + 29:59 + 15:00 = 2.7497 h.
  await setMinimum(0);
  await nextHour();
  assert.equal(await sidebar(), "4 entries, 2.75 hours");
  // The setting takes any number: 15.5 minutes drops the entry of 15 minutes and keeps the one of 29:59.
  await setMinimum(15.5);
  assert.deepEqual(await nextHour(), ["succeeded"]);
  assert.equal(await sidebar(), "3 entries, 2.50 hours");
  await setMinimum(61);
  await nextHour();
  assert.equal(await sidebar(), "0 entries, 0.00 hours");
});

test("An entry of exactly a fractional minimum stays in the ledger", async (t) => {
  const { clock, save, sidebar } = await start(t);
  // 8.3 minutes are 498 s: an entry of 8 min 18 s stays in, and one of 8 min 17 s stays out.
  const answer = await clock.sendLifecycle("SETTINGS_UPDATED", {
    settings: [
      { id: "minimumMinutes", name: "Shortest entry to keep", value: 8.3 },
    ],
  });
  assert.ok(answer.ok);
  await save(
    "POST",
    "/time-entries",
    entry("2026-11-02T10:00:00Z", "2026-11-02T10:08:18Z"),
  );
  await save(
    "POST",
    "/time-entries",
    entry("2026-11-02T11:00:00Z", "2026-11-02T11:08:17Z"),
  );
  assert.equal(await sidebar(), "1 entries, 0.14 hours");
});

test("An admin can start the backfill, and a member can neither start it nor see the total", async (t) => {
  const { clock, call, anonymous, sidebar } = await start(t);
  const post = { method: "POST" } as const;
  const member = { role: "member", user: otherUser } as const;
  const page = await clock.sendComponent("/components/ledger", member);
  assert.equal(page.status, 403);
  assert.doesNotMatch(await page.text(), /hours/);
  assert.equal(
    (await call("/actions/backfill", { ...post, ...member })).status,
    403,
  );
  assert.equal((await anonymous("/actions/backfill", post)).status, 401);
  assert.equal(await sidebar(), "0 entries, 0.00 hours");

  const started = await call("/actions/backfill", { ...post, role: "admin" });
  assert.equal(started.body.status, "started");
  for (let i = 0; i < 200 && (await sidebar()).startsWith("0 "); i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  // The backfill does one person at a time, so wait for the second one too.
  for (let i = 0; i < 200 && (await sidebar()).startsWith("1 "); i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(await sidebar(), "2 entries, 2.00 hours");
});

test("A new backfill covers everyone again, also after a person joined", async (t) => {
  const { clock, call, sidebar } = await start(t);
  const backfill = async () => {
    const { body } = await call("/actions/backfill", { method: "POST" });
    assert.equal(body.status, "started", JSON.stringify(body));
    // The last request of a backfill lists the last person's entries. Wait until the page is stable after it.
    for (let last = "", same = 0; same < 10;) {
      const text = await sidebar();
      same = text === last ? same + 1 : 0;
      last = text;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  await backfill();
  assert.equal(await sidebar(), "2 entries, 2.00 hours");
  // Changes without a webhook: a third person with 30 minutes, and 15 more minutes for the owner.
  const { entries, users } = clock.state;
  const add = (id: string, userId: string, end: string) =>
    entries.push({
      ...structuredClone(entries[0]!),
      id,
      userId,
      timeInterval: { start: "2026-10-30T09:00:00Z", end, duration: null },
    });
  const joined = "0000000000000000000000c3";
  users.push({
    ...structuredClone(users.find(({ id }) => id === otherUser)!),
    id: joined,
    name: "New Person",
    email: "new.person@example.com",
  });
  add("5eed00000000000000000001", joined, "2026-10-30T09:30:00Z");
  add("5eed00000000000000000002", clock.userId, "2026-10-30T09:15:00Z");
  await backfill();
  assert.equal(await sidebar(), "4 entries, 2.75 hours");
});

test("A stopped backfill continues with everyone it did not finish, also when the members changed", async (t) => {
  const { clock, app, call, sidebar } = await start(t);
  const { entries, users } = clock.state;
  const jobs = app.jobs.forInstallation(
    { workspaceId: clock.workspaceId, addonId: clock.addonId },
    () => Promise.reject(new Error("A status read needs no client.")),
  );
  const backfill = async () => {
    const { body } = await call("/actions/backfill", { method: "POST" });
    const { subjectId } = body as { subjectId: string };
    let subject = await jobs.status(subjectId);
    for (let i = 0; i < 500 && subject?.status !== "unowned"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      subject = await jobs.status(subjectId);
    }
    return subject?.state;
  };
  const add = (index: number, userId: string, end: string) =>
    entries.push({
      ...structuredClone(entries[0]!),
      id: "5eed" + String(index).padStart(20, "0"),
      userId,
      timeInterval: { start: "2026-10-30T09:00:00Z", end, duration: null },
    });
  const person = (id: string) => ({
    ...structuredClone(users.find((user) => user.id === otherUser)!),
    id,
    name: "Person " + id.slice(-2),
    email: id + "@example.com",
  });
  // The other person gets a second page, which fails the run after the owner is done.
  for (let i = 0; i < 209; i++) add(i, otherUser, "2026-10-30T09:06:00Z");
  users.push(person("0000000000000000000000c3"));
  assert.equal(users[0]!.id, clock.userId);
  clock.inject({
    kind: "repeat-page",
    operation: "timeEntries.listForUser",
    caller: "addon",
    page: 2,
    remaining: 1,
  });
  assert.equal(await backfill(), "failed");
  assert.equal(await sidebar(), "1 entries, 1.00 hours");
  // One person leaves. Another joins, is first in the list and has 30 minutes.
  users.pop();
  users.unshift(person("0000000000000000000000d4"));
  add(209, "0000000000000000000000d4", "2026-10-30T09:30:00Z");
  assert.equal(await backfill(), "succeeded");
  // 1 h + 1 h + 209 x 6 min + 30 min
  assert.equal(await sidebar(), "212 entries, 23.40 hours");
});

test("A repeated or skipped page from Clockify fails the job and removes nothing, and the next hour tries again", async (t) => {
  const { clock, sidebar, runDueJobs, nextHour } = await start(t);
  // 1,100 entries of 6 minutes for the other person: more than one page.
  const model = clock.state.entries.find((row) => row.userId === otherUser);
  assert.ok(model);
  for (let i = 0; i < 1100; i++) {
    const from = Date.parse("2026-01-01T00:00:00Z") + i * hourMs;
    const at = (ms: number) => new Date(ms).toISOString().slice(0, 19) + "Z";
    clock.state.entries.push({
      ...structuredClone(model),
      id: "5eed" + String(i).padStart(20, "0"),
      timeInterval: {
        start: at(from),
        end: at(from + 360_000),
        duration: "PT6M",
      },
    });
  }
  assert.deepEqual(await runDueJobs(), ["succeeded"]);
  assert.equal(await sidebar(), "1102 entries, 112.00 hours");
  for (const kind of ["repeat-page", "skip-page"] as const) {
    clock.inject({
      kind,
      operation: "timeEntries.listForUser",
      caller: "addon",
      page: 2,
      remaining: 1,
    });
    assert.deepEqual(await nextHour(), ["failed"], kind);
    assert.equal(await sidebar(), "1102 entries, 112.00 hours");
    assert.equal(clock.clearFaults(), 0, "The job did not meet the fault.");
    assert.deepEqual(await nextHour(), ["succeeded"]);
    assert.equal(await sidebar(), "1102 entries, 112.00 hours");
  }
  // Clockify sends short pages in the middle of a complete list, so the job cannot tell when one lost entries.
  clock.inject({
    kind: "partial-page",
    operation: "timeEntries.listForUser",
    caller: "addon",
    page: 2,
    remaining: 1,
  });
  await nextHour();
  assert.equal(clock.clearFaults(), 0, "The job did not meet the fault.");
  await nextHour();
  assert.equal(await sidebar(), "1102 entries, 112.00 hours");
});

test("Uninstalling removes the ledger, so a new installation starts from zero", async (t) => {
  const { clock, app, sidebar, runDueJobs } = await start(t);
  await runDueJobs();
  assert.equal(await sidebar(), "2 entries, 2.00 hours");
  const { workspaceId, addonId } = clock;
  assert.ok((await clock.sendLifecycle("DELETED")).ok);
  const left = await app.residualData({ workspaceId, addonId });
  assert.deepEqual(Object.values(left).filter(Boolean), []);
  assert.ok((await clock.sendLifecycle("INSTALLED")).ok);
  assert.equal(await sidebar(), "0 entries, 0.00 hours");
  await runDueJobs();
  assert.equal(await sidebar(), "2 entries, 2.00 hours");
});
