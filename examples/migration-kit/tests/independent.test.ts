/**
 * Acceptance tests written from the README, the page and the spec, before reading the add-on's code. The tests of a
 * deleted entry, of a check that cannot read Clockify, of the current preview and of a member's own rate were changed or
 * added afterwards.
 * Expected instants, seconds and cents are worked out by hand in the comments.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  entriesNamed,
  lab,
  LEASE_MS,
  MEMBER,
  OWNER,
  PUBLIC_PROJECT,
  type FakeHarvest,
  type Lab,
  type Transport,
} from "./lab.js";

const NEW_YORK = "America/New_York";
const HEADER =
  "id,person,email,project,notes,start,end,duration,billable,billable_rate,cost_rate";
const MINE = `Mock User,${OWNER.email}`;
const THEIRS = `Other User,${MEMBER.email}`;
const JOINED = "000000000000000000000a01";
const HIDDEN = "000000000000000000000a02";

const file = (rows: readonly string[], timeZone = NEW_YORK) => ({
  csv: [HEADER, ...rows].join("\n") + "\n",
  timeZone,
});

/** Three plain rows of 3:00, 1:20 and 1:20: 10,800 + 4,800 + 4,800 = 20,400 s. */
const THREE = [
  `1,${MINE},,Night,2026-11-30 22:30,2026-12-01 01:30,,no,,`,
  `2,${THEIRS},${PUBLIC_PROJECT.name},Morning,2026-12-01 09:00,2026-12-01 10:20,,no,,`,
  `3,${THEIRS},${PUBLIC_PROJECT.name},Later,2026-12-02 09:00,2026-12-02 10:20,,no,,`,
];

/** Call the emulated Clockify API as the workspace owner. */
async function owner(
  app: Pick<Lab, "clock">,
  method: string,
  path: string,
  body?: object,
) {
  const response = await app.clock.fetch(
    `${app.clock.backendUrl}/workspaces/${app.clock.workspaceId}${path}`,
    {
      method,
      headers: { "content-type": "application/json" },
      ...(body && { body: JSON.stringify(body) }),
    },
  );
  assert.ok(response.ok, `${method} ${path}: ${response.status}`);
}

/** What the person reads on the page, as one line of text. */
async function page(app: Lab) {
  const response = await app.clock.sendComponent("/components/migrate");
  return (await response.text()).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}

/** The one entry with this description: who, on which project, from when to when. */
function written(app: Lab, name: string) {
  const [entry, ...more] = entriesNamed(app.clock, name);
  assert.ok(entry, `${name} is in Clockify.`);
  assert.equal(more.length, 0, `${name} is in Clockify once.`);
  const project = app.clock.state.projects.find(
    ({ id }) => id === entry.projectId,
  );
  const { start, end } = entry.timeInterval as { start: string; end: string };
  return [entry.userId, project?.name ?? null, start, end];
}

/** The hourly or the cost rate of the owner in Joined Project, set by an admin in Clockify. */
const setMyRate = (
  app: Pick<Lab, "clock">,
  amount: number,
  kind: "hourly" | "cost" = "hourly",
) =>
  owner(app, "PUT", `/projects/${JOINED}/users/${OWNER.id}/${kind}-rate`, {
    amount,
  });

/** No recording has the answers for the admin who presses Close and is in no project, so they come from the model. */
const MODEL = { decisions: "model" } as const;

const joinedAt = (app: Lab) =>
  app.clock.state.projects.findIndex(({ id }) => id === JOINED);

/** Joined Project, as Clockify has it. */
const joined = (app: Lab) =>
  app.clock.state.projects[joinedAt(app)] as unknown as {
    memberships: { userId: string; costRate?: { amount: number } }[];
  };

/** The owner logs a billable hour in Joined Project, in Clockify and not through the import. */
const logAnHour = (app: Lab, description: string, start: string) =>
  owner(app, "POST", "/time-entries", {
    description,
    projectId: JOINED,
    billable: true,
    start,
    end: new Date(Date.parse(start) + 3_600_000)
      .toISOString()
      .replace(".000Z", "Z"),
  });

/** The hourly rate that Clockify shows for each of these entries, in cents. */
const ratesOf = (app: Lab, names: readonly string[]) =>
  names.map(
    (name) =>
      (
        entriesNamed(app.clock, name)[0]?.hourlyRate as
          { amount: number } | null | undefined
      )?.amount,
  );

const isCreate = (request: Request) =>
  request.method === "POST" && request.url.endsWith("/time-entries");

test("Each CSV row becomes one entry of the right person and project, also across midnight, a month's end and a clock change", async () => {
  await using app = await lab();
  const read = file([
    ...THREE,
    // New York's clocks go back at 02:00 on 1 November, so 00:30-03:30 lasts 4 hours: 14,400 s.
    `4,${MINE},,Clock change,2026-11-01 00:30,2026-11-01 03:30,,no,,`,
    // 1:30 is 5,400 s.
    `5,${THEIRS},New Alpha,Alpha,2026-12-01 23:15,,1:30,no,,`,
  ]);
  await app.importAll(read);
  // New York is UTC-4 before the change and UTC-5 after it.
  assert.deepEqual(written(app, "Night"), [
    OWNER.id,
    null,
    "2026-12-01T03:30:00Z",
    "2026-12-01T06:30:00Z",
  ]);
  assert.deepEqual(written(app, "Morning"), [
    MEMBER.id,
    PUBLIC_PROJECT.name,
    "2026-12-01T14:00:00Z",
    "2026-12-01T15:20:00Z",
  ]);
  assert.deepEqual(written(app, "Clock change"), [
    OWNER.id,
    null,
    "2026-11-01T04:30:00Z",
    "2026-11-01T08:30:00Z",
  ]);
  assert.deepEqual(written(app, "Alpha"), [
    MEMBER.id,
    "New Alpha",
    "2026-12-02T04:15:00Z",
    "2026-12-02T05:45:00Z",
  ]);
  await app.check();
  // 20,400 + 14,400 + 5,400 = 40,200 s.
  assert.match(
    await page(app),
    /Final check passed: 5 compared, 0 missing, 0 refused\. Expected 40200 s and 0 cents; found 40200 s and 0 cents\./,
  );
  assert.equal((await app.press("/actions/close")).reason, "COMPLETE");
});

test("A Harvest import writes finished time on the local day and leaves out a running timer and today's entry", async () => {
  const entry = (id: number, fields: object) => ({
    id,
    spent_date: "2026-11-30",
    hours: 2,
    rounded_hours: 2,
    notes: `Harvest ${id}`,
    is_running: false,
    billable: false,
    billable_rate: null,
    cost_rate: null,
    started_time: null,
    user: { id: 2 },
    project: { id: 10 },
    ...fields,
  });
  const harvest: FakeHarvest = {
    users: [
      { id: 2, first_name: "Other", last_name: "User", email: MEMBER.email },
    ],
    projects: [
      { id: 10, name: "Internal", code: null, client: null },
      { id: 20, name: PUBLIC_PROJECT.name, code: null, client: null },
    ],
    time_entries: [
      entry(1, {}),
      entry(2, { started_time: "11:00pm", project: { id: 20 } }),
      entry(3, { is_running: true }),
      // The emulator's clock starts on 16 December 2026.
      entry(4, { spent_date: "2026-12-16" }),
    ],
  };
  await using app = await lab({ harvest });
  const account = { accountId: "1", timeZone: NEW_YORK };

  const refused = await app.post("/actions/read", { ...account, token: "old" });
  assert.equal(refused.status, "refused");
  assert.match(String(refused.message), /Harvest did not accept the token/);
  assert.equal(await app.migration(), undefined);

  await app.importAll({ ...account, token: "harvest-token" });
  // Without a start time the day begins at 09:00 local, which is 14:00Z; 23:00 local is 04:00Z the next day.
  assert.deepEqual(written(app, "Harvest 1"), [
    MEMBER.id,
    "Internal",
    "2026-11-30T14:00:00Z",
    "2026-11-30T16:00:00Z",
  ]);
  assert.deepEqual(written(app, "Harvest 2"), [
    MEMBER.id,
    PUBLIC_PROJECT.name,
    "2026-12-01T04:00:00Z",
    "2026-12-01T06:00:00Z",
  ]);
  assert.equal(entriesNamed(app.clock, "Harvest 3").length, 0);
  assert.equal(entriesNamed(app.clock, "Harvest 4").length, 0);
});

test("Importing the same file again writes nothing, and a row changed since is reported and not written over", async () => {
  await using app = await lab();
  await app.importAll(file(THREE));
  await app.check();
  await app.press("/actions/close");
  const before = structuredClone(app.clock.state.entries);

  await app.post(
    "/actions/read",
    file([
      ...THREE.slice(0, 2),
      `3,${THEIRS},${PUBLIC_PROJECT.name},Later,2026-12-02 09:00,2026-12-02 11:00,,no,,`,
    ]),
  );
  const preview = await app.post("/actions/preview");
  assert.equal(preview.write, 0);
  assert.equal(preview.writtenEarlier, 2);
  assert.equal(preview.changedSinceImport, 1);
  const started = await app.post("/actions/start", { digest: preview.digest });
  await app.settled(String(started.subjectId));
  assert.deepEqual(app.clock.state.entries, before);
});

test("The final check fails when someone edited an imported entry in Clockify", async () => {
  await using app = await lab();
  await app.importAll(file(THREE));
  const [night] = entriesNamed(app.clock, "Night");
  assert.ok(night);
  // Half an hour longer: 20,400 + 1,800 = 22,200 s.
  await owner(app, "PUT", `/time-entries/${night.id}`, {
    start: "2026-12-01T03:30:00Z",
    end: "2026-12-01T07:00:00Z",
    description: "Night",
    billable: false,
  });
  await app.check();
  assert.match(
    await page(app),
    /Final check failed: 3 compared, 0 missing, 0 refused\. Expected 20400 s and 0 cents; found 22200 s/,
  );
  assert.equal((await app.press("/actions/close")).reason, "PARTIAL");
});

test("The final check reports an entry deleted in Clockify as missing, also after an earlier check passed", async () => {
  await using app = await lab();
  await app.importAll(file(THREE));
  await app.check();
  assert.match(await page(app), /Final check passed: 3 compared, 0 missing/);
  const [night] = entriesNamed(app.clock, "Night");
  await owner(app, "DELETE", `/time-entries/${night!.id}`);
  await app.check();
  // Without the 10,800 s of Night, 9,600 s are left.
  assert.match(
    await page(app),
    /Final check failed: 2 compared, 1 missing, 0 refused\. Expected 20400 s and 0 cents; found 9600 s/,
  );
});

test("A final check that could not read Clockify says so and does not leave an earlier pass on the page", async () => {
  let closed = false;
  const failing: Transport = (clock) => (input, init) =>
    closed
      ? Promise.resolve(
          Response.json({ message: "Access Denied" }, { status: 403 }),
        )
      : clock.fetch(input, init);
  await using app = await lab({ transport: failing });
  await app.importAll(file(THREE));
  await app.check();
  assert.match(await page(app), /Final check passed/);
  closed = true;
  await app.check();
  const shown = await page(app);
  assert.doesNotMatch(shown, /check passed/);
  assert.match(shown, /Clockify did not let the add-on read/);
});

test("An import with a row that Clockify refused does not end as passed and complete", async () => {
  const refusing: Transport = (clock) => async (input, init) => {
    const request = new Request(input, init);
    if (isCreate(request) && (await request.clone().text()).includes("Later"))
      return Response.json(
        { message: "Access Denied", code: 501 },
        { status: 403 },
      );
    return clock.fetch(request);
  };
  await using app = await lab({ transport: refusing });
  await app.importAll(file(THREE));
  assert.equal(entriesNamed(app.clock, "Later").length, 0);
  await app.check();
  // The source has 20,400 s; without Later Clockify has 15,600 s.
  assert.match(
    await page(app),
    /Final check failed: 2 compared, 0 missing, 1 refused\. Expected 20400 s and 0 cents; found 15600 s/,
  );
  assert.equal((await app.press("/actions/close")).reason, "PARTIAL");
});

test("Each billable entry is written while the member has the row's own rate, and the earlier rate comes back", async () => {
  const rates = new Map<string, number>();
  const seen: [string, number | undefined][] = [];
  const watching: Transport = (clock) => async (input, init) => {
    const request = new Request(input, init);
    const text = await request.clone().text();
    const response = await clock.fetch(request);
    const rate =
      /\/projects\/(\w+)\/users\/\w+\/hourly-rate$/.exec(request.url)?.[1] ??
      "";
    if (request.method === "PUT" && rate && response.ok)
      rates.set(rate, (JSON.parse(text) as { amount: number }).amount);
    if (isCreate(request) && response.ok) {
      const body = JSON.parse(text) as {
        description: string;
        projectId: string;
        billable: boolean;
      };
      assert.equal(body.billable, true);
      seen.push([body.description, rates.get(body.projectId)]);
    }
    return response;
  };
  await using app = await lab({ transport: watching });
  await setMyRate(app, 4000);
  await app.importAll(
    file([
      `1,${MINE},Joined Project,After the raise,2026-12-03 09:00,2026-12-03 10:20,,yes,70,`,
      `2,${MINE},Joined Project,Before the raise,2026-12-01 09:00,2026-12-01 10:15,,yes,50,`,
      `3,${MINE},Hidden Project,Elsewhere,2026-12-01 11:00,2026-12-01 13:00,,yes,60.55,`,
    ]),
  );
  assert.deepEqual(Object.fromEntries(seen), {
    "After the raise": 7000,
    "Before the raise": 5000,
    Elsewhere: 6055,
  });
  assert.equal(rates.get(JOINED), 4000);
  assert.ok(rates.has(HIDDEN));
  await app.check();
  // 80 min at 70.00 = 93.33, 75 min at 50.00 = 62.50, 2 h at 60.55 = 121.10: 276.93. 4,800 + 4,500 + 7,200 = 16,500 s.
  assert.match(
    await page(app),
    /Expected 16500 s and 27693 cents; found 16500 s and 27693 cents\./,
  );
});

test("An import changes the rate of no entry that is there, also of one from the same day", async () => {
  await using app = await lab({ emulator: { now: "2026-12-03T20:00:00Z" } });
  await setMyRate(app, 4000);
  await logAnHour(app, "In Clockify", "2026-12-03T10:00:00Z");
  await app.importAll(
    file([
      `1,${MINE},Joined Project,After the raise,2026-12-03 09:00,2026-12-03 10:20,,yes,70,`,
      `2,${MINE},Joined Project,Before the raise,2026-12-03 07:00,2026-12-03 08:15,,yes,50,`,
    ]),
  );
  assert.deepEqual(
    ratesOf(app, ["In Clockify", "After the raise", "Before the raise"]),
    [4000, 7000, 5000],
  );
  await app.check();
  // 80 min at 70.00 = 93.33, 75 min at 50.00 = 62.50: 155.83. 4,800 + 4,500 = 9,300 s.
  assert.match(
    await page(app),
    /Final check passed: 2 compared, 0 missing, 0 refused\. Expected 9300 s and 15583 cents; found 9300 s and 15583 cents\./,
  );
});

test("A row that starts after the file was read waits for the next read, because every rate of the import would reach it", async () => {
  await using app = await lab({ emulator: { now: "2026-12-03T20:00:00Z" } });
  await setMyRate(app, 4000);
  const rows = file([
    `1,${MINE},Joined Project,Started,2026-12-03 14:58,2026-12-03 15:30,,yes,50,`,
    `2,${MINE},Joined Project,Just now,2026-12-03 14:59,2026-12-03 15:30,,yes,60,`,
    `3,${MINE},Joined Project,Tomorrow,2026-12-04 09:00,2026-12-04 10:00,,yes,70,`,
  ]);
  const names = ["Started", "Just now", "Tomorrow"];
  await app.importAll(rows);
  assert.deepEqual(ratesOf(app, names), [5000, undefined, undefined]);
  const later =
    "It starts after the source was read, so the import could not keep its rate. Read the source again later.";
  assert.ok((await page(app)).includes(`2 ${later} 3 ${later}`));
  await app.check();
  assert.equal((await app.press("/actions/close")).reason, "COMPLETE");
  await app.clock.advance(24 * 3_600_000);
  await app.importAll(rows);
  assert.deepEqual(ratesOf(app, names), [5000, 6000, 7000]);
});

test("An import on a machine whose clock is ahead sends no rate that counts from the future, which Clockify refuses", async () => {
  const sent: number[] = [];
  const dated: Transport = (clock) => async (input, init) => {
    const request = new Request(input, init);
    if (request.url.endsWith("/hourly-rate")) {
      const { since } = (await request.clone().json()) as { since: string };
      sent.push(Date.parse(since) - clock.now());
    }
    const response = await clock.fetch(request);
    // The emulator sends no Date header.
    const headers = new Headers(response.headers);
    headers.set("date", new Date(clock.now()).toUTCString());
    return new Response(response.body, { status: response.status, headers });
  };
  await using app = await lab({ transport: dated, aheadMs: 4 * 60_000 });
  await app.importAll(
    file([
      `1,${MINE},Joined Project,Ahead,2026-12-01 09:00,2026-12-01 10:15,,yes,50,`,
    ]),
  );
  assert.deepEqual(ratesOf(app, ["Ahead"]), [5000]);
  assert.ok(sent.length > 0);
  assert.ok(Math.max(...sent) <= 0, `${Math.max(...sent)} ms from now`);
});

test("A later start of a finished import leaves the rate that a member got in between", async () => {
  await using app = await lab({ emulator: { now: "2026-12-10T12:00:00Z" } });
  await setMyRate(app, 4000);
  await app.importAll(
    file([
      `1,${MINE},Joined Project,Deleted,2026-12-01 09:00,2026-12-01 10:15,,yes,50,`,
    ]),
  );
  const [deleted] = entriesNamed(app.clock, "Deleted");
  await owner(app, "DELETE", `/time-entries/${String(deleted?.id)}`);
  // The check does not find the entry, so the next start writes its row again.
  await app.check();
  await setMyRate(app, 6000);
  const { digest } = await app.post("/actions/preview");
  const { subjectId } = await app.post("/actions/start", { digest });
  await app.settled(String(subjectId));
  await logAnHour(app, "Logged afterwards", "2026-12-10T10:00:00Z");
  assert.deepEqual(
    ratesOf(app, ["Deleted", "Logged afterwards"]),
    [5000, 6000],
  );
});

test("A rate that an admin changes during an import stays, and the page names the member", async () => {
  for (const name of ["First", "Second"]) {
    const raising: Transport = (clock) => async (input, init) => {
      const request = new Request(input, init);
      const text = isCreate(request) ? await request.clone().text() : "";
      const response = await clock.fetch(request);
      if (text.includes(name)) await setMyRate({ clock }, 6000);
      return response;
    };
    await using app = await lab({ transport: raising });
    await setMyRate(app, 4000);
    await app.importAll(
      file([
        `1,${MINE},Joined Project,First,2026-12-01 09:00,2026-12-01 10:15,,yes,50,`,
        `2,${MINE},Joined Project,Second,2026-12-02 09:00,2026-12-02 10:15,,yes,70,`,
      ]),
    );
    await logAnHour(app, "Logged afterwards", "2026-12-10T10:00:00Z");
    assert.deepEqual(
      ratesOf(app, ["First", "Second", "Logged afterwards"]),
      [5000, 7000, 6000],
      name,
    );
    assert.match(
      await page(app),
      /Somebody changed these rates in Clockify during the import, so they stay as they are: Mock User in Joined Project\./,
    );
  }
});

test("The own rate comes back also when Clockify still shows it while the rate of the import counts", async () => {
  await using app = await lab();
  await setMyRate(app, 4000);
  app.clock.inject({ kind: "stale-rates", remaining: 1 });
  await app.importAll(
    file([
      `1,${MINE},Joined Project,Written,2026-12-01 09:00,2026-12-01 10:15,,yes,50,`,
    ]),
  );
  await logAnHour(app, "Logged afterwards", "2026-12-10T10:00:00Z");
  assert.deepEqual(
    ratesOf(app, ["Written", "Logged afterwards"]),
    [5000, 4000],
  );
});

const refusal = () =>
  Response.json({ code: 501, message: "Entry is locked." }, { status: 400 });
const noConnection = (): Response => {
  const cause = Object.assign(new Error("refused"), { code: "ECONNREFUSED" });
  throw new TypeError("fetch failed", { cause });
};
for (const [what, part, answer] of [
  ["refuses five rows", "Row", refusal],
  ["cannot be reached", "Row", noConnection],
  ["takes the hourly rate and not the cost rate", "/cost-rate", refusal],
] as const)
  test(`An import that stops gives the member the own rates back, also when it is closed and not continued: Clockify ${what}`, async () => {
    const failing: Transport = (clock) => async (input, init) => {
      const request = new Request(input, init);
      const sent = request.url + (await request.clone().text());
      return sent.includes(part) ? answer() : clock.fetch(request);
    };
    await using app = await lab({ transport: failing, emulator: MODEL });
    await setMyRate(app, 4000);
    await setMyRate(app, 1000, "cost");
    const stopped = await app.importAll(
      file(
        [1, 2, 3, 4, 5].map(
          (n) =>
            `${n},${MINE},Joined Project,Row ${n},2026-12-02 0${n}:00,2026-12-02 0${n}:30,,yes,50,20`,
        ),
      ),
    );
    assert.equal(stopped.status, "stopped");
    // Close gives the rates back too, so this hour shows what the stop alone did.
    await logAnHour(app, "While stopped", "2026-12-10T09:00:00Z");
    assert.equal((await app.press("/actions/close")).reason, "PARTIAL");
    await logAnHour(app, "Logged afterwards", "2026-12-10T10:00:00Z");
    assert.deepEqual(
      ratesOf(app, ["While stopped", "Logged afterwards"]),
      [4000, 4000],
    );
    const me = joined(app).memberships.find((m) => m.userId === OWNER.id);
    assert.equal(me?.costRate?.amount, 1000);
  });

for (const then of [
  "Clockify answers again",
  "an admin has set it",
  "the member is gone",
  "the project is gone",
])
  test(`Close gives a member the own rate back when Clockify did not take it as the import stopped: ${then}`, async () => {
    let down = false;
    const failing: Transport = (clock) => async (input, init) => {
      const request = new Request(input, init);
      if (down && request.method !== "GET") throw new TypeError("fetch failed");
      const response = await clock.fetch(request);
      down ||= isCreate(request);
      return response;
    };
    await using app = await lab({ transport: failing, emulator: MODEL });
    await setMyRate(app, 4000);
    const stopped = await app.importAll(
      file([
        `1,${MINE},Joined Project,Written,2026-12-01 09:00,2026-12-01 10:15,,yes,50,`,
        `2,${MINE},Joined Project,Not sent,2026-12-02 09:00,2026-12-02 10:15,,yes,50,`,
      ]),
    );
    assert.equal(stopped.status, "stopped");
    const left = /Mock User in Joined Project still has a rate of the import/;
    const seen = await app.page();
    assert.match(await page(app), left);
    const refused = await app.press("/actions/close");
    assert.equal(refused.status, "failed");
    assert.match(String(refused.message), left);
    const project = joined(app);
    if (then === "Clockify answers again") down = false;
    else if (then === "an admin has set it") await setMyRate(app, 4000);
    else if (then === "the member is gone")
      project.memberships = project.memberships.filter(
        ({ userId }) => userId !== OWNER.id,
      );
    else app.clock.state.projects.splice(joinedAt(app), 1);
    // Two admins close it at once.
    const closed = await Promise.all([
      app.press("/actions/close", seen),
      app.press("/actions/close", seen),
    ]);
    assert.equal(closed.filter(({ status }) => status === "closed").length, 1);
    if (then.endsWith("gone")) return;
    await logAnHour(app, "Logged afterwards", "2026-12-10T10:00:00Z");
    assert.deepEqual(
      ratesOf(app, ["Written", "Logged afterwards"]),
      [5000, 4000],
    );
  });

test("Only an admin can open the page or use its actions", async () => {
  await using app = await lab();
  const paths = ["read", "mapping", "preview", "start", "reconcile", "close"];
  for (const role of ["member", "team_manager", "project_manager"] as const) {
    const view = await app.clock.sendComponent("/components/migrate", { role });
    assert.equal(view.status, 403, role);
    for (const path of paths) {
      const response = await app.clock.sendFromComponent(`/actions/${path}`, {
        method: "POST",
        body: file(THREE),
        role,
      });
      assert.equal(response.status, 403, `${role} ${path}`);
    }
  }
  assert.equal(await app.migration(), undefined);
  assert.equal((await app.post("/actions/read", file(THREE))).status, "read");
});

test("A start needs the current preview, and the mapping is locked once the import has started", async () => {
  await using app = await lab();
  const read = await app.post(
    "/actions/read",
    file(THREE.map((row) => row.replace(PUBLIC_PROJECT.name, "New Alpha"))),
  );
  const old = await app.post("/actions/preview");
  const mapping = read.mapping as {
    revision: number;
    people: Record<string, string>;
    projects: Record<string, string>;
  };
  assert.deepEqual(old.createProjects, ["New Alpha"]);
  const [project] = Object.keys(mapping.projects);
  assert.ok(project);
  const change = {
    mapping: JSON.stringify({
      ...mapping,
      projects: { [project]: PUBLIC_PROJECT.id },
    }),
  };
  assert.notEqual(
    (await app.press("/actions/mapping", undefined, change)).status,
    "refused",
  );
  const stale = await app.post("/actions/start", { digest: old.digest });
  assert.equal(stale.status, "refused");
  assert.equal(entriesNamed(app.clock, "Night").length, 0);

  const current = await app.post("/actions/preview");
  assert.deepEqual(current.createProjects, []);
  const outdated = await app.post("/actions/start", { digest: old.digest });
  assert.equal(outdated.code, "PLAN_STALE");
  const started = await app.post("/actions/start", { digest: current.digest });
  await app.settled(String(started.subjectId));
  assert.equal(written(app, "Morning")[1], PUBLIC_PROJECT.name);
  const late = await app.press("/actions/mapping", undefined, change);
  assert.equal(late.status, "refused");
  assert.match(String(late.message), /locked/);
});

test("Start, Close and Save mapping act on the migration of the page that the admin has open, not on a newer one of another admin", async () => {
  await using app = await lab();
  const preview = async (row: string) => {
    const { mapping } = await app.post("/actions/read", file([row]));
    await app.post("/actions/preview");
    return { page: await app.page(), mapping: JSON.stringify(mapping) };
  };
  const first = await preview(THREE[0]!);
  const second = await preview(THREE[1]!);
  const open = await app.migration();
  const started = await app.press("/actions/start", first.page);
  assert.equal(started.code, "PLAN_STALE");
  assert.match(String(started.message), /^Nothing was imported\. Someone made/);
  const saved = await app.press("/actions/mapping", first.page, {
    mapping: first.mapping,
  });
  assert.equal(saved.code, "MIGRATION_CHANGED");
  const closed = await app.press("/actions/close", first.page);
  assert.equal(closed.code, "MIGRATION_CHANGED");
  assert.deepEqual(await app.migration(), open);

  const import2 = await app.press("/actions/start", second.page);
  await app.settled(String(import2.subjectId));
  assert.equal(entriesNamed(app.clock, "Night").length, 0);
  written(app, "Morning");
});

test("The page counts the rows of its own import, not those of an earlier one", async () => {
  await using app = await lab();
  assert.doesNotMatch(await page(app), / rows\./);
  await app.importAll(file(THREE));
  assert.match(await page(app), / 3 of 3 rows\./);
  await app.press("/actions/close");
  await app.post(
    "/actions/read",
    file([`4,${MINE},,Next,2026-12-03 09:00,2026-12-03 10:00,,no,,`]),
  );
  await app.post("/actions/preview");
  assert.doesNotMatch(await page(app), / of \d+ rows\./);
  const started = await app.press("/actions/start");
  await app.settled(String(started.subjectId));
  assert.match(await page(app), / 1 of 1 rows\./);
});

test("A row whose answer was lost is in Clockify once, also after the add-on restarts and the file is read again", async () => {
  let lost = 0;
  const losing: Transport = (clock) => async (input, init) => {
    const request = new Request(input, init);
    const cut =
      lost === 0 &&
      isCreate(request) &&
      (await request.clone().text()).includes("Morning");
    const response = await clock.fetch(request);
    if (!cut) return response;
    lost++;
    throw new TypeError("fetch failed");
  };
  await using app = await lab({ transport: losing });
  await app.importAll(file(THREE));
  assert.equal(lost, 1);
  await app.press("/actions/close");
  await app.server.close();
  await app.boot();
  await app.post("/actions/read", file(THREE));
  const preview = await app.post("/actions/preview");
  assert.equal(preview.write, 0);
  assert.equal(preview.writtenEarlier, 3);
  for (const name of ["Night", "Morning", "Later"]) written(app, name);
});

test("A file with two different rows under one ID is refused by name, and the same row twice is read", async () => {
  await using app = await lab();
  const before = structuredClone(app.clock.state.entries);
  const first = `7,${MINE},,First,2026-12-01 09:00,2026-12-01 10:00,,no,,`;
  const refused = await app.post(
    "/actions/read",
    file([first, `7,${MINE},,Second,2026-12-01 11:00,2026-12-01 13:00,,no,,`]),
  );
  assert.equal(refused.status, "refused");
  assert.equal(refused.code, "FILE_REFUSED");
  // The header is row 1.
  assert.match(String(refused.message), /Rows 2 and 3 have the same ID 7\./);
  assert.equal(await app.migration(), undefined);
  assert.deepEqual(app.clock.state.entries, before);

  assert.equal(
    (await app.importAll(file([first, first, first]))).status,
    "imported",
  );
  written(app, "First");
  assert.match(await page(app), /1 rows to write.* 2 skipped/);
});

/** Let Clockify refuse the creates whose body holds one of `texts` with a reply that is not about the rate limit. */
const refusing =
  (texts: Set<string>, creates = isCreate): Transport =>
  (clock) =>
  async (input, init) => {
    const request = new Request(input, init);
    const body = creates(request) ? await request.clone().text() : "";
    return [...texts].some((text) => body.includes(text))
      ? Response.json({ message: "Refused.", code: 501 }, { status: 400 })
      : clock.fetch(request);
  };

/** Preview and start the open migration again, and wait for the import. */
async function again(app: Lab) {
  const preview = await app.post("/actions/preview");
  assert.deepEqual(preview.blockers, []);
  const started = await app.post("/actions/start", { digest: preview.digest });
  assert.equal(started.status, "started", JSON.stringify(started));
  return app.settled(String(started.subjectId));
}

test("A new start takes the earlier final check off the page, also when the import stops", async () => {
  let checked = false;
  let reads = 0;
  const failing: Transport = (clock) => (input, init) => {
    if (checked && /\/users\?/.test(new Request(input, init).url)) reads++;
    // Preview reads the members once, Start once, and then the import: Clockify refuses the third read.
    return reads > 2
      ? Promise.resolve(
          Response.json({ message: "Access Denied" }, { status: 403 }),
        )
      : clock.fetch(input, init);
  };
  await using app = await lab({ transport: failing });
  await app.importAll(file(THREE));
  await app.check();
  assert.match(await page(app), /Final check passed/);
  checked = true;
  assert.equal((await again(app)).status, "stopped");
  const shown = await page(app);
  assert.match(shown, /The import stopped\./);
  assert.doesNotMatch(shown, /Final check (passed|failed)/);
});

test("A row that Clockify refused is sent again when the admin starts the same migration again", async () => {
  const refused = new Set(["Later"]);
  await using app = await lab({ transport: refusing(refused) });
  await app.importAll(file(THREE));
  await app.check();
  assert.match(await page(app), /Final check failed: 2 compared, 0 missing, 1/);
  refused.clear();
  await again(app);
  for (const name of ["Night", "Morning", "Later"]) written(app, name);
  await app.check();
  assert.match(
    await page(app),
    /Final check passed: 3 compared, 0 missing, 0 refused\. Expected 20400 s and 0 cents; found 20400 s/,
  );
  assert.equal((await app.press("/actions/close")).reason, "COMPLETE");
});

test("A project that Clockify refused is created when the admin starts the migration again", async () => {
  const refused = new Set(["New Alpha"]);
  await using app = await lab({
    transport: refusing(
      refused,
      (request) =>
        request.method === "POST" && request.url.endsWith("/projects"),
    ),
  });
  const stopped = await app.importAll(
    file([`1,${THEIRS},New Alpha,Alpha,2026-12-01 09:00,,1:30,no,,`]),
  );
  assert.equal(stopped.stop?.code, "PROJECT_REFUSED");
  refused.clear();
  assert.equal((await again(app)).status, "imported");
  assert.equal(written(app, "Alpha")[1], "New Alpha");
});

test("The preview names each row it leaves out and why, and the final check covers only the rows to write", async () => {
  await using app = await lab();
  await app.post(
    "/actions/read",
    file([
      `1,${MINE},,Same,2026-12-01 09:00,2026-12-01 10:00,,no,,`,
      `2,${MINE},,Same,2026-12-01 09:00,2026-12-01 10:00,,yes,50,`,
    ]),
  );
  const preview = await app.post("/actions/preview");
  assert.equal(preview.write, 1);
  assert.equal(preview.skipped, 1);
  assert.deepEqual(preview.leftOut, [
    { id: "2", reason: "DUPLICATE_IN_SOURCE" },
  ]);
  assert.match(
    await page(app),
    /1 rows to write.* 1 skipped\. .* 2 The same person, project, note and times as another row/,
  );
  const started = await app.post("/actions/start", { digest: preview.digest });
  await app.settled(String(started.subjectId));
  await app.check();
  assert.match(await page(app), /Final check passed: 1 compared.* 3600 s/);
});

test("A second file that uses the IDs of the first again does not pass its check, and imports under its own name", async () => {
  const next = [
    `1,${MINE},,January,2026-12-10 09:00,2026-12-10 10:00,,no,,`,
    `2,${MINE},,Next,2026-12-11 09:00,2026-12-11 11:00,,no,,`,
  ];
  await using app = await lab();
  await app.importAll(file(THREE));
  await app.press("/actions/close");

  await app.importAll(file(next));
  await app.check();
  assert.match(
    await page(app),
    /Final check failed: 0 compared, .* 2 rows were not written, because an earlier import wrote another row under the same ID\./,
  );
  assert.equal((await app.press("/actions/close")).reason, "PARTIAL");
  assert.equal(entriesNamed(app.clock, "Next").length, 0);

  await app.importAll({ ...file(next), account: ["December"] });
  await app.check();
  // 1 h and 2 h are 10,800 s.
  assert.match(
    await page(app),
    /Final check passed: 2 compared, 0 missing, 0 refused\. Expected 10800 s/,
  );
  assert.match(await page(app), /Name of the list/);
  assert.equal((await app.press("/actions/close")).reason, "COMPLETE");
});

test("A row that repeats a row of an earlier import is not written, wherever it stands in the file", async () => {
  const same = (id: number) =>
    `${id},${THEIRS},${PUBLIC_PROJECT.name},Same,2026-12-01 09:00,2026-12-01 10:00,,no,,`;
  await using app = await lab();
  await app.importAll(file([same(1), same(2)]));
  await app.press("/actions/close");

  await app.post("/actions/read", file([same(0), same(1), same(2)]));
  const preview = await app.post("/actions/preview");
  assert.equal(preview.write, 0);
  assert.equal(preview.writtenEarlier, 1);
  assert.deepEqual(preview.leftOut, [
    { id: "0", reason: "DUPLICATE_IN_SOURCE" },
    { id: "2", reason: "DUPLICATE_IN_SOURCE" },
  ]);
  const started = await app.post("/actions/start", { digest: preview.digest });
  await app.settled(String(started.subjectId));
  written(app, "Same");
});

test("The final check does not pass while rows were held back, also when another row was written", async () => {
  await using app = await lab();
  await app.importAll(file(THREE));
  await app.press("/actions/close");
  await app.importAll(
    file([
      `1,${MINE},,January,2026-12-10 09:00,2026-12-10 10:00,,no,,`,
      `4,${MINE},,Fourth,2026-12-11 09:00,2026-12-11 11:00,,no,,`,
    ]),
  );
  await app.check();
  // Fourth has 7,200 s. January has no entry.
  assert.match(
    await page(app),
    /Final check failed: 1 compared, 0 missing, 0 refused\. Expected 7200 s and 0 cents; found 7200 s and 0 cents\. 1 rows were not written/,
  );
  assert.equal((await app.press("/actions/close")).reason, "PARTIAL");
});

test("An import that a restart continues does not send a refused row again", async () => {
  let refused = 0;
  const first = { stopped: false, closed: false };
  const stopping: Transport = (clock) => async (input, init) => {
    const request = new Request(input, init);
    const body = isCreate(request) ? await request.clone().text() : "";
    if (body.includes("Morning")) {
      refused++;
      return Response.json({ message: "Refused.", code: 501 }, { status: 400 });
    }
    if (body.includes("Later") && !first.stopped) {
      // The process ends while this request is open.
      first.stopped = true;
      while (!first.closed) await delay(5);
      throw new TypeError("fetch failed");
    }
    return clock.fetch(request);
  };
  await using app = await lab({ transport: stopping });
  await app.post("/actions/read", file(THREE));
  const preview = await app.post("/actions/preview");
  const started = await app.post("/actions/start", { digest: preview.digest });
  for (let tries = 0; !first.stopped && tries < 1_000; tries++) {
    await app.clock.advance(500);
    await delay(5);
  }
  assert.ok(first.stopped);
  assert.equal(refused, 1);
  await app.server.close();
  first.closed = true;
  await app.boot(stopping);
  await app.clock.advance(2 * LEASE_MS);
  assert.equal((await app.migration())?.status, "importing");
  await app.server.addon.runSchedules();
  // Until the hourly job has started the import again, the ended run of the first process is the latest one.
  let status = "importing";
  for (let tries = 0; status === "importing" && tries < 100; tries++) {
    status = (await app.settled(String(started.subjectId))).status;
    await delay(20);
  }
  assert.equal(status, "imported");
  written(app, "Later");
  assert.equal(refused, 1);
});

test("The preview names a skipped person's row and a changed row, not an unchanged one, and at most 200 rows", async () => {
  await using app = await lab();
  await app.importAll(file(THREE));
  await app.press("/actions/close");

  const read = await app.post(
    "/actions/read",
    file([
      THREE[0]!,
      `2,${THEIRS},${PUBLIC_PROJECT.name},Morning,2026-12-01 09:00,2026-12-01 12:00,,no,,`,
      `8,Someone Else,else@example.com,,Not ours,2026-12-03 09:00,2026-12-03 10:00,,no,,`,
    ]),
  );
  const mapping = read.mapping as { people: Record<string, string> };
  const people = read.people as { id: string; name: string }[];
  const other = people.find(({ name }) => name === "Someone Else");
  assert.ok(other);
  await app.press("/actions/mapping", undefined, {
    mapping: JSON.stringify({
      ...mapping,
      people: { ...mapping.people, [other.id]: "skip" },
    }),
  });
  const preview = await app.post("/actions/preview");
  assert.equal(preview.skipped, 3);
  assert.deepEqual(preview.leftOut, [
    { id: "2", reason: "CHANGED_SINCE_IMPORT" },
    { id: "8", reason: "PERSON_SKIPPED" },
  ]);
  assert.match(
    await page(app),
    / 2 An earlier import wrote another row under this ID\. That entry stays as it is\. 8 The mapping skips this person\./,
  );
  await app.press("/actions/close");

  // One row and 201 repeats of it.
  await app.post(
    "/actions/read",
    file(
      Array.from(
        { length: 202 },
        (_, index) =>
          `${index + 1000},${MINE},,Many,2026-12-01 09:00,2026-12-01 10:00,,no,,`,
      ),
    ),
  );
  const many = await app.post("/actions/preview");
  assert.equal(many.skipped, 201);
  assert.deepEqual(
    (many.leftOut as { id: string }[]).map(({ id }) => id),
    Array.from({ length: 200 }, (_, index) => String(index + 1001)),
  );
});

const NEW_SITE = [1, 2, 3, 4, 5, 6].map(
  (day) =>
    `n${day},${THEIRS},New Site,Site ${day},2026-12-0${day} 09:00,2026-12-0${day} 10:00,,no,,`,
);

test("An import goes on in the project that it created itself, also when the answer to that create was lost", async () => {
  for (const lost of [false, true]) {
    const refused = new Set(["Site "]);
    let cut = lost;
    const transport: Transport = (clock) => async (input, init) => {
      const request = new Request(input, init);
      const creates =
        request.method === "POST" && request.url.endsWith("/projects");
      const response = await refusing(refused)(clock)(request);
      if (!creates || !cut) return response;
      // Clockify has the project, and nobody can read it back for as long as the import looks.
      cut = false;
      unreadable = true;
      throw new TypeError("fetch failed");
    };
    let unreadable = false;
    await using app = await lab({
      transport: (clock) => {
        const inner = transport(clock);
        return (input, init) =>
          unreadable && /\/projects\?/.test(new Request(input, init).url)
            ? Promise.resolve(
                Response.json({ message: "Access Denied" }, { status: 403 }),
              )
            : inner(input, init);
      },
    });
    const stopped = await app.importAll(file(NEW_SITE));
    assert.equal(
      stopped.stop?.code,
      lost ? "PROJECT_UNCONFIRMED" : "ROW_REJECTED",
    );
    unreadable = false;
    refused.clear();
    assert.equal((await again(app)).status, "imported");
    for (let day = 1; day <= 6; day++)
      assert.equal(written(app, `Site ${day}`)[1], "New Site");
    assert.equal(
      app.clock.state.projects.filter(({ name }) => name === "New Site").length,
      1,
    );
    await app.check();
    assert.match(await page(app), /Final check passed: 6 compared/);
  }
});

test("The final check covers the rows of a project that was archived and of a person who left after the import", async () => {
  for (const [what, change] of [
    [
      "archived",
      (app: Lab) => {
        const project = app.clock.state.projects.find(
          ({ id }) => id === PUBLIC_PROJECT.id,
        );
        Object.assign(project!, { archived: true });
      },
    ],
    [
      "left",
      (app: Lab) => {
        const { users } = app.clock.state;
        users.splice(
          users.findIndex(({ id }) => id === MEMBER.id),
          1,
        );
      },
    ],
  ] as const) {
    await using app = await lab();
    await app.importAll(file(THREE));
    change(app);
    await app.check();
    assert.match(
      await page(app),
      /Final check passed: 3 compared, 0 missing, 0 refused\. Expected 20400 s/,
      what,
    );
    const { entries } = app.clock.state;
    entries.splice(entries.indexOf(entriesNamed(app.clock, "Later")[0]!), 1);
    await app.check();
    // Later has 4,800 s.
    assert.match(
      await page(app),
      /Final check failed: 2 compared, 1 missing, 0 refused\. Expected 20400 s and 0 cents; found 15600 s/,
      what,
    );
  }
});

test("The final check does not pass when a project was deleted after the import", async () => {
  await using app = await lab();
  await app.importAll(file(THREE));
  const path = `/projects/${PUBLIC_PROJECT.id}`;
  await owner(app, "PUT", path, { name: PUBLIC_PROJECT.name, archived: true });
  await owner(app, "DELETE", path);
  await app.check();
  // Clockify keeps the time of the entries and takes the project out.
  assert.match(
    await page(app),
    /Final check failed: 3 compared, 0 missing, 0 refused\. Expected 20400 s and 0 cents; found 20400 s/,
  );
});

test("Reading the file again keeps the project that the admin chose, and the page names a project that the import creates", async () => {
  await using app = await lab();
  const rows = file([
    `1,${THEIRS},Website,Design,2026-12-01 09:00,,1:30,no,,`,
    `2,${THEIRS},Shop,Build,2026-12-02 09:00,,1:30,no,,`,
  ]);
  const read = await app.post("/actions/read", rows);
  const mapping = read.mapping as { projects: Record<string, string> };
  await app.press("/actions/mapping", undefined, {
    mapping: JSON.stringify({
      ...mapping,
      projects: { ...mapping.projects, website: PUBLIC_PROJECT.id },
    }),
  });
  await app.importAll(rows);
  assert.equal(written(app, "Design")[1], PUBLIC_PROJECT.name);
  assert.match(await page(app), /The import creates these projects: Shop\./);
});

test("Reading the file again drops the choice of a project that was archived since", async () => {
  await using app = await lab();
  const rows = file([`1,${THEIRS},Website,Design,2026-12-01 09:00,,1:30,no,,`]);
  const { mapping } = await app.post("/actions/read", rows);
  await app.press("/actions/mapping", undefined, {
    mapping: JSON.stringify({
      ...(mapping as object),
      projects: { website: PUBLIC_PROJECT.id },
    }),
  });
  const project = app.clock.state.projects.find(
    ({ id }) => id === PUBLIC_PROJECT.id,
  );
  Object.assign(project!, { archived: true });
  const read = await app.post("/actions/read", rows);
  assert.deepEqual((read.mapping as { projects: object }).projects, {
    website: "create",
  });
});

test("A billable row with rate 0 is written as not billable, and a rate without a project blocks the import", async () => {
  await using app = await lab();
  await app.importAll(
    file([
      `1,${THEIRS},Joined Project,Paid,2026-12-01 09:00,,1,yes,80,`,
      `2,${THEIRS},Joined Project,Free,2026-12-01 10:00,,1,yes,0,`,
    ]),
  );
  assert.equal(entriesNamed(app.clock, "Free")[0]?.billable, false);
  await app.check();
  // One hour at 80.00.
  assert.match(
    await page(app),
    /Final check passed: 2 compared, .* 7200 s and 8000 cents; found 7200 s and 8000 cents/,
  );
  await app.press("/actions/close");

  await app.post(
    "/actions/read",
    file([
      `3,${THEIRS},,Loose,2026-12-02 09:00,,1,yes,80,`,
      `4,${THEIRS},,Unpaid,2026-12-02 11:00,,1,no,80,`,
    ]),
  );
  const { blockers } = await app.post("/actions/preview");
  assert.deepEqual(
    (blockers as { code: string }[]).map(({ code }) => code),
    ["RATE_PROJECT"],
  );
  assert.match(await page(app), /These rows are billable .* no project: 3\./);
});

test("The page names the rows that the read left out and why", async () => {
  await using app = await lab();
  const read = await app.post(
    "/actions/read",
    file([THREE[0]!, `bad,${MINE},,Bad,02.02.2026 10:00,,1,no,,`]),
  );
  assert.equal(
    read.message,
    "1 rows are read. 1 rows are left out; the page names them.",
  );
  const named =
    /Rows that the read left out: 1.* bad Row 3: the start or the end is not a time\./;
  assert.match(await page(app), named);
  await app.post("/actions/preview");
  const shown = await page(app);
  assert.match(shown, named);
  assert.doesNotMatch(shown, /No row is left out/);
});

test("The admin can read a part of a Harvest account by its dates", async () => {
  const harvest: FakeHarvest = {
    users: [
      { id: 2, first_name: "Other", last_name: "User", email: MEMBER.email },
    ],
    projects: [{ id: 20, name: PUBLIC_PROJECT.name }],
    time_entries: [
      {
        id: 1,
        spent_date: "2026-02-02",
        hours: 1,
        is_running: true,
        billable: false,
        user: { id: 2 },
        project: { id: 20 },
      },
    ],
    requests: [],
  };
  await using app = await lab({ harvest });
  const response = await app.clock.sendComponent("/components/migrate");
  const fields = [
    ...(await response.text()).matchAll(/<input[^>]* name="(from|to)"/g),
  ].map(([, name]) => name);
  assert.deepEqual(fields, ["from", "to"]);
  const connection = { token: ["harvest-token"], accountId: ["42"] };
  const wrong = await app.post("/actions/read", {
    ...connection,
    from: ["2026-02-31"],
  });
  assert.equal(wrong.code, "HARVEST_RANGE");
  assert.equal(harvest.requests?.length, 0);
  await app.post("/actions/read", {
    ...connection,
    from: ["2026-02-01"],
    to: ["2026-02-28"],
  });
  assert.match(
    harvest.requests!.find(({ path }) => path.includes("time_entries"))!.path,
    /from=2026-02-01&to=2026-02-28/,
  );
  assert.match(await page(app), / 1 The timer still runs\./);
});
