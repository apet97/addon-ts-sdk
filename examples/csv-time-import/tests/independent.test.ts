import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  HEADER,
  MEMBER,
  OWNER,
  entriesNamed,
  gate,
  isEntryWrite,
  lab,
  previewed,
  type Lab,
} from "./lab.js";

// These tests come from the promise that a customer reads: the add-on's description and the text on
// its page. Each expected instant is worked out by hand. New York is UTC-5 in winter and UTC-4 in
// summer, and its 2026 clock changes are on 8 March and 1 November. The other member is in UTC.
const NEW_YORK = { timeZone: "America/New_York" };
const JOINED = "000000000000000000000a01";
const JOINED_TASK = "000000000000000000000b01";
const PUBLIC = "000000000000000000000a03";
const MOCK_TAG = "000000000000000000000c01";

async function start(emulator: { timeZone?: string } = {}): Promise<Lab> {
  const run = await lab({ store: "sqlite", emulator });
  // The first page adds the admin who imports. Clockify gives an admin the tasks of a private project that they are not
  // in (recorded), but the emulator refuses that request. So the owner lets them in first.
  await run.page();
  const { users, projects } = run.clock.state as unknown as {
    users: { id: string; roles: { role: string }[] }[];
    projects: { id: string; memberships: { userId: string }[] }[];
  };
  const admin = users.find(
    ({ id, roles }) =>
      id !== OWNER.id && roles.some(({ role }) => role === "WORKSPACE_ADMIN"),
  );
  const { memberships } = projects.find(({ id }) => id === JOINED) ?? {};
  assert.ok(admin && memberships?.[0]);
  memberships.push({ ...memberships[0], userId: admin.id });
  return run;
}

const file = (...rows: string[]) => [HEADER, ...rows].join("\n") + "\n";

/** A one-hour row of the owner, without a project. */
const hour = (description: string, from: string) =>
  `${OWNER.email},,,,${description},${from},,1:00,no`;

/** Do what a person does: preview, press Start, wait for the end. */
async function importFile(run: Lab, text: string): Promise<string> {
  const { importId } = await previewed(run, text);
  assert.equal((await run.action("/actions/start")).status, "started");
  return run.settled(importId);
}

/** What the workspace holds under a description. */
const saved = (run: Lab, description: string) =>
  entriesNamed(run.clock, description).map((entry) => {
    const { start, end } = entry.timeInterval as {
      start: string;
      end: string | null;
    };
    return { user: entry.userId, project: entry.projectId, start, end };
  });

const interval = (run: Lab, description: string) =>
  saved(run, description).map((entry) => [entry.start, entry.end]);

/** The page as a person reads it, without the markup. */
const read = async (run: Lab) =>
  (await run.page()).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

/** Change the workspace as its owner does in Clockify. */
async function inClockify(
  run: Lab,
  method: string,
  path: string,
  body?: object,
) {
  const { backendUrl, workspaceId } = run.clock;
  const response = await run.clock.fetch(
    `${backendUrl}/workspaces/${workspaceId}/time-entries${path}`,
    {
      method,
      headers: { "content-type": "application/json" },
      ...(body && { body: JSON.stringify(body) }),
    },
  );
  assert.ok(response.ok, `${method} ${path} answered ${response.status}`);
}

test("Each row becomes one entry of its own person and project, at the wall-clock time of that person.", async () => {
  await using run = await start(NEW_YORK);
  const before = run.clock.state.entries.length;
  const status = await importFile(
    run,
    file(
      // The last evening of November in New York is already December in UTC.
      `${OWNER.email},Joined Project,Joined Task,Mock Tag,Month end,2026-11-30 23:30,2026-12-01 01:15,,yes`,
      // The same wall-clock time for the member in UTC, given by name and with a duration.
      `${MEMBER.name},Public Project,,,Month end UTC,2026-11-30 23:30,,1:45,no`,
      // Sunday night to Monday, with the hours as a decimal number.
      hour("Week end", "2026-12-06 23:30").replace("1:00", "1.5"),
      // An offset in the file decides, not the person's time zone.
      hour("Offset", "2026-12-07T09:00:00+02:00"),
    ),
  );
  assert.equal(status, "completed");
  assert.equal(run.clock.state.entries.length, before + 4);
  assert.deepEqual(saved(run, "Month end"), [
    {
      user: OWNER.id,
      project: JOINED,
      start: "2026-12-01T04:30:00Z",
      end: "2026-12-01T06:15:00Z",
    },
  ]);
  const [entry] = entriesNamed(run.clock, "Month end");
  assert.ok(entry);
  assert.equal(entry.taskId, JOINED_TASK);
  assert.deepEqual(entry.tagIds, [MOCK_TAG]);
  assert.equal(entry.billable, true);
  assert.deepEqual(saved(run, "Month end UTC"), [
    {
      user: MEMBER.id,
      project: PUBLIC,
      start: "2026-11-30T23:30:00Z",
      end: "2026-12-01T01:15:00Z",
    },
  ]);
  assert.deepEqual(interval(run, "Week end"), [
    ["2026-12-07T04:30:00Z", "2026-12-07T06:00:00Z"],
  ]);
  assert.deepEqual(interval(run, "Offset"), [
    ["2026-12-07T07:00:00Z", "2026-12-07T08:00:00Z"],
  ]);
});

test("A night with a clock change keeps the wall-clock end and the real duration, and a skipped time is not imported.", async () => {
  await using run = await start(NEW_YORK);
  const status = await importFile(
    run,
    file(
      // 00:30 is UTC-4 and 03:00 is UTC-5: the wall clock shows 2:30 h, but 3:30 h pass.
      `${OWNER.email},,,,Autumn end,2026-11-01 00:30,2026-11-01 03:00,,no`,
      `${OWNER.email},,,,Autumn duration,2026-11-01 00:30,,2:30,no`,
      `${OWNER.email},,,,Skipped,2026-03-08 02:30,,1:00,no`,
    ),
  );
  assert.equal(status, "completed");
  assert.deepEqual(interval(run, "Autumn end"), [
    ["2026-11-01T04:30:00Z", "2026-11-01T08:00:00Z"],
  ]);
  assert.deepEqual(interval(run, "Autumn duration"), [
    ["2026-11-01T04:30:00Z", "2026-11-01T07:00:00Z"],
  ]);
  assert.deepEqual(saved(run, "Skipped"), []);
});

test("The seconds of a start, an end and a duration count.", async () => {
  await using run = await start(NEW_YORK);
  const status = await importFile(
    run,
    file(
      // 45 seconds after 23:59:30, the next day is 15 seconds old. New York is at UTC-5.
      `${OWNER.email},,,,Over midnight,2026-11-30 23:59:30,,0:00:45,no`,
      // From 22:14:45 to 00:00:15 it is 1:45:30. In the last row, the end is one second later.
      `${OWNER.email},,,,Both,2026-12-02 22:14:45,2026-12-03 00:00:15,1:45:30,no`,
      `${OWNER.email},,,,A second off,2026-12-03 22:14:45,2026-12-04 00:00:16,1:45:30,no`,
    ),
  );
  assert.equal(status, "completed");
  assert.deepEqual(interval(run, "Over midnight"), [
    ["2026-12-01T04:59:30Z", "2026-12-01T05:00:15Z"],
  ]);
  assert.deepEqual(interval(run, "Both"), [
    ["2026-12-03T03:14:45Z", "2026-12-03T05:00:15Z"],
  ]);
  assert.deepEqual(saved(run, "A second off"), []);
});

test("A preview changes nothing in Clockify, and a cancelled preview cannot start.", async () => {
  await using run = await start();
  const before = structuredClone(run.clock.state.entries);
  const preview = await previewed(run, file(hour("Plan", "2026-12-02 09:00")));
  assert.deepEqual(
    preview.rows.map(({ row, outcome }) => [row, outcome]),
    [[2, "pending"]],
  );
  await run.clock.advance(3_600_000);
  assert.deepEqual(run.clock.state.entries, before);
  const opened = await run.page();
  assert.equal((await run.action("/actions/cancel")).status, "cancelled");
  assert.equal((await run.action("/actions/start", opened)).status, "nothing");
  assert.deepEqual(run.clock.state.entries, before);
});

test("Rows with a mistake are named with their line and stay out, and the good rows are imported.", async () => {
  await using run = await start();
  const text = file(
    hour("Good", "2026-12-02 09:00"),
    hour("Stranger", "2026-12-02 10:00").replace(OWNER.email, "no@example.com"),
    `${OWNER.email},No Project,,,Unknown project,2026-12-02 11:00,,1:00,no`,
    `${OWNER.email},Joined Project,Public Task,,Task elsewhere,2026-12-02 12:00,,1:00,no`,
    `${OWNER.email},,,,Backwards,2026-12-02 14:00,2026-12-02 13:00,,no`,
    `${OWNER.email},,,,Contradiction,2026-12-02 15:00,2026-12-02 16:00,2:00,no`,
    `${OWNER.email},,,,"Commas, ""quotes""",2026-12-02 17:00,,1:00,no`,
  );
  const preview = await previewed(run, text);
  assert.deepEqual(
    preview.rows.filter((row) => row.problem).map(({ row }) => row),
    [3, 4, 5, 6, 7],
  );
  const before = run.clock.state.entries.length;
  assert.equal(await importFile(run, text), "completed");
  assert.equal(run.clock.state.entries.length, before + 2);
  assert.equal(saved(run, "Good").length, 1);
  assert.equal(saved(run, 'Commas, "quotes"').length, 1);
  assert.match(await read(run), /2 created, 0 refused, 5 not valid/);
});

test("The same file a second time adds nothing, also for an entry late in the evening in New York.", async () => {
  await using run = await start(NEW_YORK);
  const text = file(
    hour("Late", "2026-12-06 23:30"),
    `${MEMBER.name},Public Project,,,Early,2026-12-07 00:00,,1:00,no`,
  );
  assert.equal(await importFile(run, text), "completed");
  const after = structuredClone(run.clock.state.entries);
  const again = await previewed(run, text);
  assert.deepEqual(
    again.rows.map(({ outcome }) => outcome),
    ["exists", "exists"],
  );
  await run.action("/actions/start");
  await run.clock.advance(60_000);
  assert.deepEqual(run.clock.state.entries, after);
});

test("An entry that was deleted or moved in Clockify after an import can be imported again.", async () => {
  await using run = await start();
  const text = file(
    hour("Deleted", "2026-12-02 09:00"),
    hour("Moved", "2026-12-02 11:00"),
    // Later than the moved entry, so the add-on reads that entry too.
    hour("Kept", "2026-12-04 13:00"),
  );
  assert.equal(await importFile(run, text), "completed");
  const id = (name: string) => entriesNamed(run.clock, name)[0]?.id;
  await inClockify(run, "DELETE", `/${id("Deleted")}`);
  await inClockify(run, "PUT", `/${id("Moved")}`, {
    start: "2026-12-03T11:00:00Z",
    end: "2026-12-03T12:00:00Z",
    description: "Moved",
    billable: false,
  });
  assert.equal(await importFile(run, text), "completed");
  assert.deepEqual(interval(run, "Deleted"), [
    ["2026-12-02T09:00:00Z", "2026-12-02T10:00:00Z"],
  ]);
  assert.deepEqual(interval(run, "Moved").sort(), [
    ["2026-12-02T11:00:00Z", "2026-12-02T12:00:00Z"],
    ["2026-12-03T11:00:00Z", "2026-12-03T12:00:00Z"],
  ]);
  assert.equal(saved(run, "Kept").length, 1);
});

test("A running timer keeps running and does not count as the finished entry in the file.", async () => {
  await using run = await start();
  // The emulator's clock starts at 2026-12-16T12:00:00Z.
  await inClockify(run, "POST", "", {
    start: "2026-12-16T11:00:00Z",
    description: "Timer",
  });
  const text = file(hour("Timer", "2026-12-16 11:00"));
  assert.equal(await importFile(run, text), "completed");
  assert.deepEqual(interval(run, "Timer"), [
    ["2026-12-16T11:00:00Z", null],
    ["2026-12-16T11:00:00Z", "2026-12-16T12:00:00Z"],
  ]);
});

test("The preview names a row that Clockify never accepts, and the import completes with the other rows.", async () => {
  await using run = await start();
  // Clockify answers 400 to an entry over 999 hours and to a description over 3000 characters
  // (docs/api-behavior.md of clockify-ts-sdk). Nothing is saved, so nothing is unknown. No recording has an entry of
  // exactly 999 hours: that row follows the text of Clockify's message. A time stamp as the duration ends after the
  // last date that a computer can write.
  const text = file(
    hour("Too long", "2026-10-01 09:00").replace("1:00", "1000:00"),
    hour("x".repeat(3001), "2026-12-02 09:00"),
    hour("After", "2026-12-02 11:00"),
    hour("z".repeat(3000), "2026-12-02 13:00"),
    hour("Longest", "2026-10-01 09:00").replace("1:00", "999:00"),
    hour("Stamp", "2026-12-02 15:00").replace("1:00", "202612021300"),
    hour("Digits", "2026-12-02 15:00").replace("1:00", "9".repeat(400)),
  );
  const preview = await previewed(run, text);
  assert.deepEqual(
    preview.rows.map(({ outcome }) => outcome),
    [
      "invalid",
      "invalid",
      "pending",
      "pending",
      "pending",
      "invalid",
      "invalid",
    ],
  );
  assert.match(preview.rows[0]?.problem ?? "", /999 hours/);
  assert.match(preview.rows[1]?.problem ?? "", /3000 characters/);
  for (const index of [5, 6])
    assert.match(preview.rows[index]?.problem ?? "", /duration is too long/);
  const status = await importFile(run, text);
  assert.deepEqual(saved(run, "Too long"), []);
  assert.equal(saved(run, "After").length, 1);
  const page = await read(run);
  assert.match(page, / 0 unknown, 0 waiting/);
  assert.match(page, /3 created/);
  assert.equal(status, "completed");
});

test("After a stop in the middle of a write, the next process ends the import by itself with each entry once.", async () => {
  const held = gate(2);
  await using run = await lab({ store: "sqlite", transport: held.transport });
  const names = ["One", "Two", "Three", "Four"];
  const { importId } = await previewed(
    run,
    file(...names.map((name, day) => hour(name, `2026-12-0${day + 1} 09:00`))),
  );
  assert.equal((await run.action("/actions/start")).status, "started");
  await held.held;
  await run.server.close();
  // Clockify still gets the write that the stopped process had sent.
  held.release("forward");
  const next = await run.boot();
  await run.clock.advance(2 * 3_600_000);
  await next.addon.runSchedules();
  // The hourly job starts the import in the background, so wait until it has moved on.
  let page = await read(run);
  for (let poll = 0; poll < 500 && page.includes("The import runs."); poll++) {
    await run.settled(importId);
    await delay(10);
    page = await read(run);
  }
  assert.match(page, /The import is complete\. 4 created/);
  for (const name of names) assert.equal(saved(run, name).length, 1, name);
});

test("When Clockify saves an entry but its answer is lost, the entry is not added twice.", async () => {
  let lost = 0;
  await using run = await lab({
    store: "sqlite",
    transport: (clock) => async (input, init) => {
      const request = new Request(input, init);
      const write = isEntryWrite(request);
      const response = await clock.fetch(request);
      if (write && ++lost === 1) throw new TypeError("fetch failed");
      return response;
    },
  });
  const status = await importFile(
    run,
    file(hour("Lost", "2026-12-02 09:00"), hour("Next", "2026-12-02 11:00")),
  );
  assert.equal(status, "completed");
  assert.equal(saved(run, "Lost").length, 1);
  assert.equal(saved(run, "Next").length, 1);
  assert.match(await read(run), /2 created/);
});

test("Only an admin can open the page, preview, start or cancel.", async () => {
  await using run = await start();
  const text = file(hour("Waiting", "2026-12-02 09:00"));
  await previewed(run, text);
  const before = structuredClone(run.clock.state.entries);
  const member = { role: "member", user: MEMBER.id } as const;
  const page = await run.clock.sendComponent("/components/import", member);
  assert.equal(page.status, 403);
  for (const action of ["preview", "start", "cancel"]) {
    const path = `/actions/${action}`;
    const body = { csv: text };
    const refused = await run.clock.sendFromComponent(path, {
      ...member,
      method: "POST",
      body,
    });
    assert.equal(refused.status, 403, path);
    const anonymous = await fetch(run.server.url + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(anonymous.status, 401, path);
  }
  await run.clock.advance(60_000);
  assert.deepEqual(run.clock.state.entries, before);
  assert.match(await read(run), /1 waiting/);
});

test("A file can have 1000 rows and 1 MiB, and one more is refused.", async () => {
  await using run = await start();
  const rows = Array.from({ length: 1001 }, (_, index) =>
    hour(`Row ${index}`, "2026-12-02 09:00"),
  );
  const full = await previewed(run, file(...rows.slice(0, 1000)));
  assert.equal(full.rows.length, 1000);
  assert.equal((await run.preview(file(...rows))).code, 400);
  const short = file(hour("", "2026-12-02 09:00"));
  const wide = (length: number) =>
    file(hour("y".repeat(length - short.length), "2026-12-02 09:00"));
  assert.equal((await run.preview(wide(1_000_000))).code, 200);
  const large = await run.clock.sendFromComponent("/actions/preview", {
    method: "POST",
    body: { csv: wide(1_048_576) },
  });
  assert.equal(large.status, 413);
});
