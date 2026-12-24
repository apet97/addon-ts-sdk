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
const NONE =
  "No checked entry of yours misses a required field. An admin can check the last 30 days on the settings page.";
const LIST = "Your entries that miss a required field (latest 50):";

/**
 * The entry of a recorded TIME_ENTRY_UPDATED delivery (time-entry-updated.json in the Clockify SDK's evidence), with this
 * workspace's IDs. A delivery holds the tags and the task as objects, and neither `tagIds` nor `taskId`.
 */
const recorded = (fields: object) => ({
  id: "65f7c3a4b8e8a30000001010",
  description: "Recorded",
  userId: OWNER,
  billable: true,
  projectId: JOINED,
  timeInterval: {
    start: "2026-12-15T09:00:00Z",
    end: "2026-12-15T10:00:00Z",
    duration: "PT1H",
  },
  workspaceId: "000000000000000000000001",
  isLocked: false,
  hourlyRate: null,
  costRate: null,
  customFieldValues: [],
  type: "REGULAR",
  currentlyRunning: false,
  task: null,
  tags: [],
  ...fields,
});
const RECORDED_TAG = { id: "65f7c3a4b8e8a30000001007", name: "zz-tag" };
const RECORDED_TASK = { id: "65f7c3a4b8e8a30000001005", name: "zz-task" };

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
    id: "c" + seeded.toString(16).padStart(23, "0"),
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

/** Clockify's answer to the read of an entry that it does not have, or does not show yet. */
const notFound = () =>
  Response.json(
    { code: 501, message: "Time entry doesn't belong to Workspace" },
    { status: 400 },
  );
/** `during` runs while the answer to a request is on its way, and can give another answer. */
const clockifyFetch =
  (during?: (request: Request) => unknown) =>
  async (request: Request, next: (request: Request) => Promise<Response>) => {
    const response = await next(request.clone());
    const other = await during?.(request);
    return other instanceof Response ? other : response;
  };

async function start(
  t: TestContext,
  required: Record<string, boolean> = { forceProjects: true },
  {
    now = NOW,
    during,
    ...options
  }: Options & {
    now?: string;
    during?: Parameters<typeof clockifyFetch>[0];
  } = {},
) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(now) });
  const twin = await startTwin(t, {
    now,
    settings: { ...emulatorSettings(), ...required },
    transport: clockifyFetch(during),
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
  /** Time passes for Clockify and for the add-on. */
  const pass = async (ms: number) => {
    t.mock.timers.tick(ms);
    await clock.advance(ms);
  };
  const save = async (method: string, path: string, body?: unknown) => {
    const saved = await twin.user(method, "/time-entries" + path, body);
    assert.ok(saved.status < 300, JSON.stringify(saved.body));
    return saved.body;
  };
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
      const jobs = twin.app.jobs.forInstallation({ workspaceId, addonId }, () =>
        Promise.reject(new Error("Reading a status calls no Clockify.")),
      );
      for (let i = 0; i < 500; i += 1) {
        const job = await jobs.status(body.subjectId);
        if (job?.status === "unowned") return job.state;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error("The backfill did not end.");
    },
    pass,
    save,
    /**
     * Save before the workspace requires these fields, and let the add-on hear of it afterwards: Clockify refuses to save
     * an entry that misses a required field, and sends a delivery again that the add-on could not answer.
     */
    saveBefore: async (
      required: readonly string[],
      ...saved: Parameters<typeof save>
    ) => {
      const all = (on: boolean) =>
        clock.configure({
          settings: Object.fromEntries(required.map((name) => [name, on])),
        });
      all(false);
      refuseNext(twin);
      await save(...saved);
      all(true);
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
  assert.deepEqual((await app.settings()).slice(2), [
    "6 entries miss a required field.",
    "Mock User: 3",
    "Other User: 3",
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
  const app = await start(t);
  const timer = await app.save("POST", "", {
    start: "2026-12-16T11:00:00Z",
    description: "Running",
  });
  assert.equal(timer.timeInterval.end, null);
  const stop = await app.user("PATCH", `/user/${OWNER}/time-entries`, {
    end: "2026-12-16T11:30:00Z",
  });
  assert.equal(stop.status, 400);
  assert.match(String(stop.body.message), /Project is either required field/);
  await app.saveBefore(["forceProjects"], "PUT", "/" + timer.id, {
    start: "2026-12-16T11:00:00Z",
    description: "Still running",
  });
  await app.pass(61_000);
  assert.equal(await app.received(), "Entry changes received for you: 1.");
  assert.deepEqual(await app.missing(), []);
  assert.equal(await app.backfill(), "succeeded");
  assert.deepEqual(await app.missing(), [OWNER_SEEDED]);
});

const SEEDED_ENTRY = "/000000000000000000001201";
const TAG = "000000000000000000000c01";
const describe = (description: string, tagIds: string[] = []) => ({
  start: "2026-12-15T09:00:00Z",
  end: "2026-12-15T10:00:00Z",
  description,
  tagIds,
});

test("the stop of a timer counts as a change", async (t) => {
  const app = await start(t);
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

test("both parts of a split entry count as a change and are listed", async (t) => {
  const app = await start(t);
  await app.clock.act("timeEntries.split", {
    timeEntryId: SEEDED_ENTRY.slice(1),
    at: "2026-12-15T09:30:00Z",
  });
  assert.equal(await app.received(), "Entry changes received for you: 2.");
  assert.deepEqual(await app.missing(), [
    "2026-12-15T09:30:00Z · Own finished entry · missing project",
    OWNER_SEEDED,
  ]);
});

test("an entry that is edited and then edited back is listed as it is now", async (t) => {
  const app = await start(t, { forceTags: true });
  for (const round of [1, 2]) {
    // Both rounds send the same two bodies.
    await app.saveBefore(["forceTags"], "PUT", SEEDED_ENTRY, describe("Call"));
    await app.pass(61_000);
    assert.deepEqual(
      await app.missing(),
      ["2026-12-15T09:00:00Z · Call · missing tag"],
      `round ${round}`,
    );
    await app.save("PUT", SEEDED_ENTRY, describe("Call", [TAG]));
    assert.deepEqual(await app.missing(), [], `round ${round}`);
  }
  assert.equal(await app.received(), "Entry changes received for you: 4.");
});

test("an entry that is deleted, restored and deleted again is not listed", async (t) => {
  const app = await start(t);
  await app.backfill();
  await app.save("DELETE", SEEDED_ENTRY);
  assert.deepEqual(await app.missing(), []);
  await app.clock.act("timeEntries.restore", {
    timeEntryId: SEEDED_ENTRY.slice(1),
  });
  assert.deepEqual(await app.missing(), [OWNER_SEEDED]);
  // Clockify sends the old deletion again.
  const deletion = app.clock.events.find(
    ({ eventType }) => eventType === "TIME_ENTRY_DELETED",
  );
  // A refusal of the add-on or a failure of Clockify says nothing about the entry, so the deletion must come again.
  for (const kind of ["expired-token", "server-error"] as const) {
    app.clock.inject({
      kind,
      operation: "timeEntries.get",
      caller: "addon",
      remaining: 100,
    });
    const refused = await app.clock.sendWebhook(
      "TIME_ENTRY_DELETED",
      JSON.parse(deletion!.requestBody),
    );
    assert.equal(refused.status, 500, kind);
    app.clock.clearFaults();
    assert.deepEqual(await app.missing(), [OWNER_SEEDED], kind);
  }
  const again = await app.clock.sendWebhook(
    "TIME_ENTRY_DELETED",
    JSON.parse(deletion!.requestBody),
  );
  assert.ok(again.ok);
  assert.deepEqual(await app.missing(), [OWNER_SEEDED]);
  await app.save("DELETE", SEEDED_ENTRY);
  assert.deepEqual(await app.missing(), []);
});

test("a deletion that Clockify delivers late or again does not hide an entry that was restored", async (t) => {
  const app = await start(t);
  await app.backfill();
  await app.pass(1_000);
  refuseNext(app);
  await app.save("DELETE", SEEDED_ENTRY);
  const deletion = app.clock.events.at(-1);
  assert.equal(deletion?.eventType, "TIME_ENTRY_DELETED");
  await app.clock.act("timeEntries.restore", {
    timeEntryId: SEEDED_ENTRY.slice(1),
  });
  assert.deepEqual(await app.missing(), [OWNER_SEEDED]);
  // Late: the second attempt of the refused deletion.
  await app.pass(61_000);
  assert.deepEqual(await app.missing(), [OWNER_SEEDED]);
  // Again: the same body once more.
  const again = await app.clock.sendWebhook(
    "TIME_ENTRY_DELETED",
    JSON.parse(deletion.requestBody),
  );
  assert.equal(again.status, 204);
  assert.deepEqual(await app.missing(), [OWNER_SEEDED]);
  await app.save("DELETE", SEEDED_ENTRY);
  assert.deepEqual(await app.missing(), []);
});

/** `arm(act)` does `act` once, during the next read of the seeded entry. */
function onNextRead() {
  let armed: (() => unknown) | undefined;
  return {
    arm: (act: () => unknown) => {
      armed = act;
    },
    armed: () => armed !== undefined,
    during: ({ method, url }: Request) => {
      if (!armed || method !== "GET" || !url.endsWith(SEEDED_ENTRY)) return;
      const act = armed;
      armed = undefined;
      return act();
    },
  };
}

test("an entry that Clockify still returns after its deletion leaves the list with the next backfill", async (t) => {
  const trailing = onNextRead();
  const app = await start(t, undefined, { during: trailing.during });
  await app.backfill();
  const before = await app.user("GET", "/time-entries" + SEEDED_ENTRY);
  trailing.arm(() => Response.json(before.body));
  await app.save("DELETE", SEEDED_ENTRY);
  assert.equal(trailing.armed(), false);
  assert.deepEqual(await app.missing(), [OWNER_SEEDED]);
  await app.pass(61_000);
  assert.equal(await app.backfill(), "succeeded");
  assert.deepEqual(await app.missing(), []);
});

test("an entry that Clockify does not return right after its restore is listed by the next backfill", async (t) => {
  let hidden = 0;
  const app = await start(t, undefined, {
    during: ({ method, url }) => {
      if (!hidden || method !== "GET" || !url.endsWith(SEEDED_ENTRY)) return;
      hidden -= 1;
      return notFound();
    },
  });
  await app.backfill();
  await app.save("DELETE", SEEDED_ENTRY);
  // One read for each event of the undo: TIME_ENTRY_RESTORED and NEW_TIME_ENTRY.
  hidden = 2;
  await app.clock.act("timeEntries.restore", {
    timeEntryId: SEEDED_ENTRY.slice(1),
  });
  assert.equal(hidden, 0);
  assert.deepEqual(await app.missing(), []);
  await app.pass(61_000);
  assert.equal(await app.backfill(), "succeeded");
  assert.deepEqual(await app.missing(), [OWNER_SEEDED]);
});

test("a restored entry that Clockify does not return and that has a tag is not reported without one", async (t) => {
  const app = await start(t, { forceTags: true });
  const reply = await app.clock.sendWebhook(
    "TIME_ENTRY_RESTORED",
    recorded({ tags: [RECORDED_TAG] }),
  );
  assert.ok(reply.ok);
  assert.deepEqual(await app.missing(), []);
});

test("an entry that is deleted while the add-on reads it for a restore is not listed", async (t) => {
  const overlap = onNextRead();
  const app = await start(t, undefined, { during: overlap.during });
  await app.backfill();
  await app.save("DELETE", SEEDED_ENTRY);
  overlap.arm(async () => {
    t.mock.timers.tick(1_000);
    await app.save("DELETE", SEEDED_ENTRY);
  });
  await app.clock.act("timeEntries.restore", {
    timeEntryId: SEEDED_ENTRY.slice(1),
  });
  assert.equal(overlap.armed(), false);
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
    kind: "expired-token",
    caller: "addon",
    remaining: 1,
  });

test("a change that Clockify delivers late does not undo a newer change", async (t) => {
  const app = await start(t, { forceDescription: true });
  await app.saveBefore(["forceDescription"], "PUT", SEEDED_ENTRY, describe(""));
  await app.save("PUT", SEEDED_ENTRY, describe("Newer text"));
  assert.deepEqual(await app.missing(), []);
  await app.pass(61_000);
  assert.ok(app.clock.events.every(({ status }) => status === "SUCCEEDED"));
  assert.deepEqual(await app.missing(), []);
  assert.equal(await app.received(), "Entry changes received for you: 2.");
});

test("a change that Clockify delivers after the deletion does not list the entry", async (t) => {
  const app = await start(t, { forceDescription: true });
  await app.saveBefore(["forceDescription"], "PUT", SEEDED_ENTRY, describe(""));
  await app.save("DELETE", SEEDED_ENTRY);
  await app.pass(61_000);
  assert.ok(app.clock.events.every(({ status }) => status === "SUCCEEDED"));
  assert.deepEqual(await app.missing(), []);
});

test("a change that Clockify delivers three days after the deletion does not list the entry", async (t) => {
  const app = await start(t, { forceDescription: true });
  await app.saveBefore(["forceDescription"], "PUT", SEEDED_ENTRY, describe(""));
  const change = app.clock.events.at(-1)!;
  assert.equal(change.eventType, "TIME_ENTRY_UPDATED");
  await app.save("DELETE", SEEDED_ENTRY);
  // The last repeat comes 72 hours after the one before it, and people save other entries until then.
  await app.pass(73 * 3_600_000);
  await app.save("POST", "", describe("Call"));
  const late = await app.clock.sendWebhook(
    change.eventType,
    JSON.parse(change.requestBody),
  );
  assert.ok(late.ok);
  assert.deepEqual(await app.missing(), []);
});

test("an entry that is deleted while the add-on reads it for an edit is not listed", async (t) => {
  let deleteNow: (() => Promise<void>) | undefined;
  const app = await start(t, undefined, {
    during: async ({ url }) => {
      if (deleteNow && url.endsWith("/time-entries" + SEEDED_ENTRY)) {
        const act = deleteNow;
        deleteNow = undefined;
        await act();
      }
    },
  });
  await app.backfill();
  await app.saveBefore(
    ["forceProjects"],
    "PUT",
    SEEDED_ENTRY,
    describe("Edited"),
  );
  let deleted = 0;
  deleteNow = async () => {
    t.mock.timers.tick(1_000);
    await app.save("DELETE", SEEDED_ENTRY);
    deleted += 1;
  };
  await app.pass(61_000);
  assert.equal(deleted, 1);
  assert.ok(app.clock.events.every(({ status }) => status === "SUCCEEDED"));
  assert.deepEqual(await app.missing(), []);
});

test("an entry that Clockify does not return yet is judged by the tags and the task of its delivery", async (t) => {
  const app = await start(t, { forceTags: true, forceTasks: true });
  const send = async (id: string, fields: object) => {
    // The emulator does not have the entry and answers the add-on's read with Clockify's 400 for a missing entry.
    const body = recorded({ id: id.padStart(24, "d"), ...fields });
    const reply = await app.clock.sendWebhook("TIME_ENTRY_UPDATED", body);
    assert.ok(reply.ok);
  };
  await send("1", { tags: [RECORDED_TAG], task: RECORDED_TASK });
  assert.deepEqual(await app.missing(), []);
  await send("2", { description: "Tag only", tags: [RECORDED_TAG] });
  assert.deepEqual(await app.missing(), [
    "2026-12-15T09:00:00Z · Tag only · missing task",
  ]);
});

test("a webhook that Clockify repeats is counted once", async (t) => {
  const app = await start(t, { forceTags: true });
  await app.save("PUT", SEEDED_ENTRY, describe("Once", [TAG]));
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
  assert.deepEqual(await app.missing(), []);
});

/** Clockify sends the last webhook of this event once more. */
async function repeat({ clock }: Twin, event: string) {
  const sent = clock.events
    .filter(({ eventType }) => eventType === event)
    .at(-1);
  assert.ok(sent);
  const again = await clock.sendWebhook(
    sent.eventType,
    JSON.parse(sent.requestBody),
  );
  assert.ok(again.ok);
}

test("a webhook that Clockify repeats after a backfill is counted once", async (t) => {
  const app = await start(t, { forceTags: true });
  await app.save("PUT", SEEDED_ENTRY, describe("Once", [TAG]));
  await app.pass(61_000);
  assert.equal(await app.backfill(), "succeeded");
  await repeat(app, "TIME_ENTRY_UPDATED");
  assert.equal(await app.received(), "Entry changes received for you: 1.");
  assert.deepEqual(await app.missing(), []);
});

test("a repeated webhook of an entry that a backfill found deleted is not counted and does not list the entry", async (t) => {
  const app = await start(t, { forceTags: true });
  await app.saveBefore(["forceTags"], "PUT", SEEDED_ENTRY, describe("Gone"));
  await app.pass(61_000);
  assert.deepEqual(await app.missing(), [
    "2026-12-15T09:00:00Z · Gone · missing tag",
  ]);
  lose(app);
  await app.pass(61_000);
  assert.equal(await app.backfill(), "succeeded");
  assert.deepEqual(await app.missing(), []);
  await repeat(app, "TIME_ENTRY_UPDATED");
  assert.equal(await app.received(), "Entry changes received for you: 1.");
  assert.deepEqual(await app.missing(), []);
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
  assert.deepEqual((await app.settings()).slice(2), [
    "62 entries miss a required field.",
    "Mock User: 61",
    "Other User: 1",
  ]);
});

test("the settings page does not show the ID of a person who left", async (t) => {
  const app = await start(t, undefined, {});
  assert.equal(await app.backfill(), "succeeded");
  const { users } = app.clock.state;
  users.splice(
    users.findIndex(({ id }) => id !== OWNER),
    1,
  );
  assert.deepEqual((await app.settings()).slice(3), [
    "Mock User: 1",
    "Someone who left the workspace: 1",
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
  assert.deepEqual((await app.settings()).slice(2), [
    "1 entries miss a required field.",
    "Mock User: 1",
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
  const finished = async () => (await app.settings())[1];
  const fails = async () => {
    await app.pass(60_000);
    app.clock.inject({ kind: "expired-token", caller: "addon", remaining: 50 });
    assert.notEqual(await app.backfill(), "succeeded");
    app.clock.clearFaults();
  };
  await fails();
  assert.equal(await finished(), "No backfill has finished yet.");
  await app.backfill();
  const first = "The last backfill finished at 2026-12-16 12:01 UTC.";
  assert.equal(await finished(), first);
  assert.deepEqual(await app.missing(), [OWNER_SEEDED]);
  lose(app);
  await fails();
  assert.equal(await finished(), first);
  assert.deepEqual(await app.missing(), [OWNER_SEEDED]);
  assert.equal(await app.backfill(), "succeeded");
  assert.equal(
    await finished(),
    "The last backfill finished at 2026-12-16 12:02 UTC.",
  );
  assert.deepEqual(await app.missing(), []);
  assert.deepEqual(await app.missing({ user: OTHER, role: "member" }), [
    OTHER_SEEDED,
  ]);
});

test("after a project is deleted, the list has its entries with the next backfill, as the settings page says", async (t) => {
  const app = await start(
    t,
    { forceProjects: true },
    {
      seed: {
        entries: [
          entry(
            OWNER,
            "2026-12-14T08:00:00Z",
            "2026-12-14T09:00:00Z",
            "Work",
            PUBLIC,
          ),
        ],
      },
    },
  );
  await app.backfill();
  assert.deepEqual(await app.missing(), [OWNER_SEEDED]);
  const path = `/projects/${PUBLIC}`;
  const { body } = await app.user("GET", path);
  await app.user("PUT", path, { name: body.name, archived: true });
  assert.ok((await app.user("DELETE", path)).status < 300);
  assert.match(
    (await app.settings())[0]!,
    /again after .*, or after a project, task or tag is deleted/,
  );
  await app.pass(60_000);
  await app.backfill();
  assert.deepEqual(await app.missing(), [
    OWNER_SEEDED,
    "2026-12-14T08:00:00Z · Work · missing project",
  ]);
});

test("a backfill keeps an entry that moves to an earlier page while it reads, and drops the one that was deleted", async (t) => {
  // 250 entries, one for each minute, and the seeded one: the newest 200 are page 1.
  const minute = (i: number) =>
    new Date(Date.UTC(2026, 11, 10, 0, i)).toISOString().replace(".000Z", "Z");
  const entries = Array.from({ length: 250 }, (_, i) =>
    entry(OWNER, minute(i), minute(i + 1), `Entry ${i}`),
  );
  let shift = false;
  const app = await start(t, undefined, {
    seed: { entries },
    during: async ({ url }) => {
      if (shift && url.includes(`/user/${OWNER}/time-entries`)) {
        shift = false;
        await app.save("DELETE", SEEDED_ENTRY);
      }
    },
  });
  assert.equal(await app.backfill(), "succeeded");
  assert.ok((await app.settings()).includes("Mock User: 251"));
  await app.pass(1_000);
  shift = true;
  assert.equal(await app.backfill(), "succeeded");
  assert.equal(shift, false);
  assert.ok((await app.settings()).includes("Mock User: 250"));
});

test("a backfill keeps an entry that is restored while the backfill reads it", async (t) => {
  const restore = onNextRead();
  const app = await start(t, undefined, { during: restore.during });
  await app.backfill();
  // The add-on does not hear of the deletion.
  refuseNext(app);
  await app.save("DELETE", SEEDED_ENTRY);
  await app.pass(1_000);
  restore.arm(() =>
    app.clock.act("timeEntries.restore", {
      timeEntryId: SEEDED_ENTRY.slice(1),
    }),
  );
  assert.equal(await app.backfill(), "succeeded");
  assert.equal(restore.armed(), false);
  assert.deepEqual(await app.missing(), [OWNER_SEEDED]);
});
