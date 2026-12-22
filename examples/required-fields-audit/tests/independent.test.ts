// Acceptance tests from the outside: the README, the spec and the words on the two pages are the promise.
// Nothing here imports the add-on's own code, and every expected value is worked out by hand.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { emulatorSettings } from "@apet97/clockify115-testkit/emulator";
import { startTwin } from "./twin.js";

type Options = NonNullable<Parameters<typeof startTwin>[1]>;
type Twin = Awaited<ReturnType<typeof startTwin>>;

const OWNER = "000000000000000000000002";
const OTHER = "0000000000000000000000b2";
const JOINED = "000000000000000000000a01";
const PUBLIC = "000000000000000000000a03";
const NOW = "2026-12-16T12:00:00.000Z";
// The emulator's own seed: one entry without a project for each person, on the day before NOW.
const OWNER_SEEDED =
  "2026-12-15T09:00:00Z · Own finished entry · missing project";
const OTHER_SEEDED =
  "2026-12-15T11:00:00Z · Other finished entry · missing project";
const NONE = "None of your entries miss a required field.";
const LIST = "Your entries that miss a required field (latest 50):";

let seeded = 0;
function entry(
  userId: string,
  start: string,
  end: string,
  description: string,
  projectId: string | null = null,
) {
  seeded += 1;
  return {
    id: seeded.toString(16).padStart(24, "c"),
    workspaceId: "000000000000000000000001",
    userId,
    description,
    projectId,
    taskId: null,
    tagIds: [],
    type: "REGULAR",
    billable: false,
    isLocked: false,
    kioskId: null,
    hourlyRate: null,
    costRate: null,
    customFieldValues: [],
    timeInterval: { start, end, duration: "PT1H" },
  };
}

async function start(
  t: TestContext,
  required: Record<string, boolean> = { forceProjects: true },
  { now = NOW, ...options }: Options & { now?: string } = {},
) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(now) });
  const twin = await startTwin(t, {
    now,
    settings: { ...emulatorSettings(), ...required },
    ...options,
  });
  return { ...twin, ...actions(twin, t) };
}

function actions(twin: Twin, t: TestContext) {
  const { clock } = twin;
  /** The paragraphs that a person reads on a page. */
  const read = async (path: string, viewer: object) => {
    const response = await clock.sendComponent(path, viewer);
    const html = await response.text();
    assert.equal(response.status, 200, html);
    return [...html.matchAll(/<p>(.*?)<\/p>/gs)].map((found) =>
      String(found[1]),
    );
  };
  const sidebar = (viewer: object = {}) => read("/components/audit", viewer);
  return {
    sidebar,
    /** Only the lines below "Your entries that miss a required field". */
    missing: async (viewer: object = {}) => {
      const lines = await sidebar(viewer);
      if (lines.includes(NONE)) return [];
      assert.ok(lines.includes(LIST), lines.join("\n"));
      return lines.slice(lines.indexOf(LIST) + 1);
    },
    received: async () =>
      (await sidebar()).find((line) => line.startsWith("Entry changes")),
    settings: () => read("/settings", {}),
    /** Press Backfill, wait for the job and return how it ended. */
    backfill: async () => {
      const { status, body } = await twin.call("/actions/backfill", {
        method: "POST",
      });
      assert.equal(status, 200);
      assert.equal(body.status, "started");
      const { workspaceId, addonId } = clock;
      const jobs = twin.server.addon.jobs.forInstallation(
        { workspaceId, addonId },
        () => Promise.reject(new Error("Reading a status calls no Clockify.")),
      );
      for (let i = 0; i < 500; i += 1) {
        const job = await jobs.status(body.subjectId);
        if (job?.status === "unowned") return job.state;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error("The backfill did not end.");
    },
    /** Time passes for Clockify and for the add-on. */
    pass: async (ms: number) => {
      t.mock.timers.tick(ms);
      await clock.advance(ms);
    },
    save: async (method: string, path: string, body?: unknown) => {
      const saved = await twin.user(method, "/time-entries" + path, body);
      assert.ok(saved.status < 300, JSON.stringify(saved.body));
      return saved.body;
    },
  };
}

test("backfill lists for each person their own entries of the last 30 days that miss a required field, and what each one misses", async (t) => {
  const app = await start(
    t,
    { forceProjects: true, forceDescription: true },
    {
      seed: {
        entries: [
          entry(OWNER, "2026-12-14T08:00:00Z", "2026-12-14T09:00:00Z", ""),
          entry(
            OWNER,
            "2026-12-13T08:00:00Z",
            "2026-12-13T09:00:00Z",
            "",
            JOINED,
          ),
          entry(
            OWNER,
            "2026-12-12T08:00:00Z",
            "2026-12-12T09:00:00Z",
            "Complete",
            PUBLIC,
          ),
          entry(
            OTHER,
            "2026-12-14T08:00:00Z",
            "2026-12-14T09:00:00Z",
            "Complete",
            JOINED,
          ),
          entry(
            OTHER,
            "2026-12-13T08:00:00Z",
            "2026-12-13T09:00:00Z",
            "<b>Call</b>",
          ),
          entry(
            OTHER,
            "2026-12-12T08:00:00Z",
            "2026-12-12T09:00:00Z",
            "",
            PUBLIC,
          ),
          // 41 days before NOW: "the last 30 days" leaves it out.
          entry(OTHER, "2026-11-05T08:00:00Z", "2026-11-05T09:00:00Z", "Old"),
        ],
      },
    },
  );
  assert.deepEqual(await app.missing(), []);
  assert.equal(await app.backfill(), "succeeded");
  assert.equal(
    (await app.sidebar())[0],
    "This workspace requires project, description on each entry.",
  );
  assert.deepEqual(await app.missing(), [
    OWNER_SEEDED,
    "2026-12-14T08:00:00Z · No description · missing project, description",
    "2026-12-13T08:00:00Z · No description · missing description",
  ]);
  assert.deepEqual(await app.missing({ user: OTHER, role: "member" }), [
    OTHER_SEEDED,
    "2026-12-13T08:00:00Z · &lt;b&gt;Call&lt;/b&gt; · missing project",
    "2026-12-12T08:00:00Z · No description · missing description",
  ]);
  assert.deepEqual((await app.settings()).slice(1), [
    "6 entries miss a required field.",
    `User ${OWNER}: 3`,
    `User ${OTHER}: 3`,
  ]);
});

for (const [timeZone, now, from, to] of [
  // 23:30 on 30 November to 00:30 on 1 December in Auckland (UTC+13), 90 minutes before the backfill.
  [
    "Pacific/Auckland",
    "2026-11-30T12:00:00.000Z",
    "2026-11-30T10:30:00Z",
    "2026-11-30T11:30:00Z",
  ],
  // 23:30 on 31 October to 00:30 on 1 November in Los Angeles (UTC-7), 29 days and 20 hours before the backfill.
  [
    "America/Los_Angeles",
    "2026-12-01T02:30:00.000Z",
    "2026-11-01T06:30:00Z",
    "2026-11-01T07:30:00Z",
  ],
] as const)
  test(`backfill finds an entry across midnight at the end of a month when the installer lives in ${timeZone}`, async (t) => {
    const app = await start(t, undefined, {
      now,
      timeZone,
      seed: { entries: [entry(OTHER, from, to, "Night shift")] },
    });
    assert.equal(await app.backfill(), "succeeded");
    const lines = await app.missing({ user: OTHER, role: "member" });
    assert.ok(
      lines.includes(`${from} · Night shift · missing project`),
      lines.join("\n"),
    );
  });

test("a running timer is not listed, because Clockify does not let it stop before the required fields are set", async (t) => {
  // The emulator starts a timer without a required project from its behaviour model, and answers 501 to its stop. The
  // API behaviour guide of the Clockify SDK has the rule: such a timer runs, and Clockify refuses to stop it.
  const app = await start(t, undefined, { decisions: "model" });
  const timer = await app.save("POST", "", {
    start: "2026-12-16T11:00:00Z",
    description: "Running",
  });
  assert.equal(timer.timeInterval.end, null);
  await app.save("PUT", "/" + timer.id, {
    start: "2026-12-16T11:00:00Z",
    description: "Still running",
  });
  assert.equal(await app.received(), "Entry changes received for you: 1.");
  assert.deepEqual(await app.missing(), []);
  assert.equal(await app.backfill(), "succeeded");
  assert.deepEqual(await app.missing(), [OWNER_SEEDED]);
});

const SEEDED_ENTRY = "/000000000000000000001201";
const describe = (description: string) => ({
  start: "2026-12-15T09:00:00Z",
  end: "2026-12-15T10:00:00Z",
  description,
});

test("the stop of a timer counts as a change", async (t) => {
  // No recording covers a timer on a project, or its stop in a workspace that requires one.
  const app = await start(t, {}, { decisions: "model" });
  await app.save("POST", "", {
    start: "2026-12-16T11:00:00Z",
    projectId: PUBLIC,
  });
  const received = await app.received();
  const stopped = await app.user("PATCH", `/user/${OWNER}/time-entries`, {
    end: "2026-12-16T11:30:00Z",
  });
  assert.equal(stopped.status, 200, JSON.stringify(stopped.body));
  // The add-on does not follow the start of a timer, so the stop is the first change it receives.
  assert.equal(received, "Entry changes received for you: 0.");
  assert.equal(await app.received(), "Entry changes received for you: 1.");
});

test("a split entry counts as a change and is listed", async (t) => {
  const app = await start(t);
  await app.clock.act("timeEntries.split", {
    timeEntryId: SEEDED_ENTRY.slice(1),
    at: "2026-12-15T09:30:00Z",
  });
  assert.equal(await app.received(), "Entry changes received for you: 1.");
  assert.deepEqual(await app.missing(), [OWNER_SEEDED]);
});

test("an entry that is edited and then edited back is listed as it is now", async (t) => {
  const app = await start(t);
  for (const text of ["Draft", "Review", "Draft"]) {
    await app.save("PUT", SEEDED_ENTRY, describe(text));
    assert.deepEqual(await app.missing(), [
      `2026-12-15T09:00:00Z · ${text} · missing project`,
    ]);
  }
  assert.equal(await app.received(), "Entry changes received for you: 3.");
});

test("an entry that is deleted, restored and deleted again is not listed", async (t) => {
  const app = await start(t);
  await app.backfill();
  await app.user("GET", "/time-entries" + SEEDED_ENTRY);
  await app.save("DELETE", SEEDED_ENTRY);
  assert.deepEqual(await app.missing(), []);
  await app.clock.act("timeEntries.restore", {
    timeEntryId: SEEDED_ENTRY.slice(1),
  });
  assert.deepEqual(await app.missing(), [OWNER_SEEDED]);
  await app.save("DELETE", SEEDED_ENTRY);
  assert.deepEqual(await app.missing(), []);
});

/** The seeded entry goes from Clockify without a webhook. */
function lose({ clock }: Twin) {
  const { entries } = clock.state;
  const at = entries.findIndex((row) => row.id === SEEDED_ENTRY.slice(1));
  assert.ok(at >= 0);
  entries.splice(at, 1);
}

/** The add-on cannot answer the next webhook, so Clockify sends that one again a minute later. */
const refuseNext = (twin: Twin) =>
  twin.clock.inject({
    kind: "server-error",
    caller: "addon",
    remaining: 1,
  });

test("a change that Clockify delivers late does not undo a newer change", async (t) => {
  const app = await start(t);
  refuseNext(app);
  await app.save("PUT", SEEDED_ENTRY, describe("Older text"));
  await app.save("PUT", SEEDED_ENTRY, describe("Newer text"));
  const newer = ["2026-12-15T09:00:00Z · Newer text · missing project"];
  assert.deepEqual(await app.missing(), newer);
  await app.pass(120_000);
  assert.deepEqual(await app.missing(), newer);
  assert.equal(await app.received(), "Entry changes received for you: 2.");

  refuseNext(app);
  await app.save("PUT", SEEDED_ENTRY, describe("Last text"));
  // The emulator has no recording of a read of an entry deleted through its API and would answer 501. An entry that is
  // gone from its records gets the recorded 400, as a deleted one does on Clockify, so the test sends the deletion.
  const body = JSON.parse(app.clock.events.at(-1)?.requestBody ?? "") as object;
  lose(app);
  const deleted = await app.clock.sendWebhook("TIME_ENTRY_DELETED", body);
  assert.ok(deleted.ok);
  await app.pass(120_000);
  assert.deepEqual(await app.missing(), []);
  assert.ok(app.clock.events.every(({ status }) => status === "SUCCEEDED"));
});

test("a webhook that Clockify repeats is counted and listed once", async (t) => {
  const app = await start(t);
  await app.save("PUT", SEEDED_ENTRY, describe("Once"));
  const sent = app.clock.events.at(-1);
  assert.ok(sent);
  for (let i = 0; i < 2; i += 1) {
    const again = await app.clock.sendWebhook(
      sent.eventType,
      JSON.parse(sent.requestBody),
    );
    assert.ok(again.ok);
  }
  assert.equal(await app.received(), "Entry changes received for you: 1.");
  assert.deepEqual(await app.missing(), [
    "2026-12-15T09:00:00Z · Once · missing project",
  ]);
});

test("a member cannot open the settings or start a backfill, and a stranger cannot open anything", async (t) => {
  const app = await start(t);
  const member = { user: OTHER, role: "member" } as const;
  assert.equal(
    (await app.clock.sendComponent("/settings", member)).status,
    403,
  );
  const refused = await app.call("/actions/backfill", {
    method: "POST",
    ...member,
  });
  assert.equal(refused.status, 403);
  assert.equal((await app.anonymous("/components/audit")).status, 401);
  assert.equal(
    (await app.anonymous("/actions/backfill", { method: "POST" })).status,
    401,
  );
  assert.deepEqual(await app.missing(member), []);
});

test("the sidebar shows the latest 50 of 61 entries and the settings page counts all 61", async (t) => {
  // One entry on each quarter of an hour from midnight on 10 December, so entry 59 starts at 14:45.
  const quarter = (i: number) =>
    new Date(Date.UTC(2026, 11, 10, 0, i * 15))
      .toISOString()
      .replace(".000Z", "Z");
  const entries = Array.from({ length: 60 }, (_, i) =>
    entry(OWNER, quarter(i), quarter(i + 1), `Entry ${i}`),
  );
  const app = await start(t, undefined, { seed: { entries } });
  assert.equal(await app.backfill(), "succeeded");
  const lines = await app.missing();
  assert.equal(lines.length, 50);
  assert.equal(lines[0], OWNER_SEEDED);
  assert.equal(lines[1], "2026-12-10T14:45:00Z · Entry 59 · missing project");
  assert.equal(lines[49], "2026-12-10T02:45:00Z · Entry 11 · missing project");
  assert.deepEqual((await app.settings()).slice(1), [
    "62 entries miss a required field.",
    `User ${OWNER}: 61`,
    `User ${OTHER}: 1`,
  ]);
});

test("an entry misses only fields that the workspace requires today", async (t) => {
  const app = await start(
    t,
    { forceProjects: true, forceDescription: true },
    {
      seed: {
        entries: [
          entry(OWNER, "2026-12-14T08:00:00Z", "2026-12-14T09:00:00Z", ""),
        ],
      },
    },
  );
  await app.backfill();
  app.clock.configure({ settings: { forceProjects: false } });
  assert.deepEqual(await app.missing(), [
    "2026-12-14T08:00:00Z · No description · missing description",
  ]);
  assert.deepEqual((await app.settings()).slice(1), [
    "1 entries miss a required field.",
    `User ${OWNER}: 1`,
  ]);
  app.clock.configure({ settings: { forceDescription: false } });
  assert.deepEqual(await app.sidebar(), [
    "This workspace requires no entry fields.",
    "Entry changes received for you: 0.",
    NONE,
  ]);
});

test("a backfill that Clockify fails keeps the list, and the next one corrects it", async (t) => {
  const app = await start(t);
  await app.backfill();
  assert.deepEqual(await app.missing(), [OWNER_SEEDED]);
  lose(app);
  await app.pass(60_000);
  app.clock.inject({ kind: "expired-token", caller: "addon", remaining: 50 });
  assert.notEqual(await app.backfill(), "succeeded");
  app.clock.clearFaults();
  assert.deepEqual(await app.missing(), [OWNER_SEEDED]);
  assert.equal(await app.backfill(), "succeeded");
  assert.deepEqual(await app.missing(), []);
  assert.deepEqual(await app.missing({ user: OTHER, role: "member" }), [
    OTHER_SEEDED,
  ]);
});
