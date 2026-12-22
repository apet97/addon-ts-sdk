import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { startTwin } from "./twin.js";

// These tests check the promise of the add-on (its pages, spec and README) from outside.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ME = "000000000000000000000002";
const OTHER = "0000000000000000000000b2";
const JOINED = "000000000000000000000a01";
const PUBLIC = "000000000000000000000a03";
const TAG = "000000000000000000000c01";
const HEADING = "Your entries that miss a required field (latest 50):";

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 19) + "Z";

/** A time entry that exists before the add-on is installed, so no webhook ever told it. */
function seeded(
  number: number,
  userId: string,
  description: string,
  start: number,
  hours: number | null,
  fields: { projectId?: string; tagIds?: string[] } = {},
) {
  return {
    id: "a" + number.toString(16).padStart(23, "0"),
    workspaceId: "000000000000000000000001",
    userId,
    description,
    projectId: null,
    taskId: null,
    tagIds: [],
    billable: false,
    type: "REGULAR",
    isLocked: false,
    customFieldValues: [],
    kioskId: null,
    hourlyRate: null,
    costRate: null,
    timeInterval: {
      start: iso(start),
      end: hours === null ? null : iso(start + hours * HOUR),
      duration: hours === null ? null : `PT${hours}H`,
    },
    ...fields,
  };
}

/**
 * The entry of a recorded TIME_ENTRY_UPDATED delivery (time-entry-updated.json in the Clockify SDK's evidence), with this
 * workspace's IDs. A delivery holds the tags and the task as objects, and neither `tagIds` nor `taskId`.
 */
const recorded = (fields: object) => ({
  id: "65f7c3a4b8e8a30000001010",
  description: "Recorded",
  userId: ME,
  billable: true,
  projectId: JOINED,
  timeInterval: {
    start: iso(Date.now() - 3 * HOUR),
    end: iso(Date.now() - 2 * HOUR),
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

type Seed = ReturnType<typeof seeded>;

/**
 * The add-on's way to the emulator. The emulator has no recording of an add-on's read of an entry deleted through its API
 * and answers 501. Clockify answers 400, as for an entry it never had (the Clockify SDK's api-behavior.md, "Deleted
 * entry"). `during` runs while the answer to a request is on its way, and can give another answer.
 */
const notFound = () =>
  Response.json(
    { code: 501, message: "Time entry doesn't belong to Workspace" },
    { status: 400 },
  );
const clockifyFetch =
  (during?: (request: Request) => unknown) =>
  async (request: Request, next: (request: Request) => Promise<Response>) => {
    const response = await next(request.clone());
    const other = await during?.(request);
    if (other instanceof Response) return other;
    if (
      response.status !== 501 ||
      !(await response.clone().text()).includes("read of a deleted record")
    )
      return response;
    return notFound();
  };

async function open(
  t: TestContext,
  entries: Seed[],
  {
    during,
    ...options
  }: Parameters<typeof startTwin>[1] & {
    during?: Parameters<typeof clockifyFetch>[0];
  } = {},
) {
  // The entries of these tests lie around the real time, so the clock of the emulator and the add-on starts there.
  const twin = await startTwin(t, {
    now: new Date().toISOString(),
    seed: { entries },
    transport: clockifyFetch(during),
    ...options,
  });
  const { clock, user, call, app } = twin;
  // The emulator seeds one entry for each user; these tests count only their own.
  for (const { id } of Object.values(clock.fixtures.entries)) {
    const found = clock.state.entries.findIndex((entry) => entry.id === id);
    clock.state.entries.splice(found, 1);
  }
  const paragraphs = async (path: string, viewer = {}) => {
    const response = await clock.sendComponent(path, viewer);
    assert.equal(response.status, 200, path);
    return [...(await response.text()).matchAll(/<p>(.*?)<\/p>/g)].map(
      ([, text = ""]) => text,
    );
  };
  /** Switch the workspace's required fields, as an admin does in Clockify's settings. */
  const require = (settings: Record<string, boolean>) =>
    clock.configure({ settings });
  /** Clockify fails for the add-on while `change` is delivered, so that delivery comes again later. */
  const delayed = async (change: () => Promise<void>) => {
    clock.inject({ kind: "expired-token", caller: "addon", remaining: 1000 });
    await change();
    clock.clearFaults();
    assert.equal(clock.events.at(-1)?.status, "RETRYING");
  };
  return {
    ...twin,
    require,
    delayed,
    /**
     * Save before the workspace requires `field`, and let the add-on hear of it a minute later: Clockify refuses to save
     * an entry that misses a required field.
     */
    before: async (field: string, change: () => Promise<void>) => {
      require({ [field]: false });
      await delayed(change);
      require({ [field]: true });
    },
    settingsPage: () => paragraphs("/settings"),
    page: (viewer = {}) => paragraphs("/components/audit", viewer),
    /** The entries on a viewer's audit page as "description: missing fields". */
    listed: async (viewer = {}) => {
      const text = await paragraphs("/components/audit", viewer);
      const from = text.indexOf(HEADING);
      if (from < 0) {
        assert.equal(
          text.at(-1),
          "None of your entries miss a required field.",
        );
        return [];
      }
      return text
        .slice(from + 1)
        .map((row) => row.replace(/^\S+ · (.*) · missing /, "$1: "));
    },
    /** Press Backfill and wait until the job has ended. */
    backfill: async (state = "succeeded") => {
      const { status, body } = await call("/actions/backfill", {
        method: "POST",
        body: {},
      });
      assert.equal(status, 200, JSON.stringify(body));
      assert.equal(body.status, "started");
      const jobs = app.jobs.forInstallation(
        { workspaceId: clock.workspaceId, addonId: clock.addonId },
        () => Promise.reject(new Error("A status read calls no Clockify.")),
      );
      for (let tries = 0; tries < 400; tries++) {
        const run = await jobs.status(String(body.subjectId));
        if (run?.status === "unowned" && run.state !== "idle") {
          assert.equal(run.state, state);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.fail("The backfill did not end.");
    },
    /** Save an entry in Clockify's editor, which sends every field. */
    save: async (
      entry: Seed,
      change: { description?: string; tagIds?: string[]; projectId?: string },
    ) => {
      const { status, body } = await user("PUT", "/time-entries/" + entry.id, {
        start: entry.timeInterval.start,
        ...(entry.timeInterval.end && { end: entry.timeInterval.end }),
        description: entry.description,
        billable: false,
        tagIds: entry.tagIds,
        ...change,
      });
      assert.equal(status, 200, JSON.stringify(body));
    },
    remove: async (entry: Seed) =>
      assert.equal(
        (await user("DELETE", "/time-entries/" + entry.id)).status,
        204,
      ),
  };
}

test("Backfill lists for each person the entries of the last 30 days that miss a field, and only those", async (t) => {
  // Kolkata is UTC+05:30 all year. Its last Sunday 23:00 is 17:30 UTC, and the entry ends at 01:00 on
  // Monday, so it crosses midnight and the end of the week there but not in UTC.
  const now = Date.now();
  const today = Math.floor(now / DAY) * DAY;
  const sunday = today - (new Date(today).getUTCDay() || 7) * DAY;
  const twin = await open(
    t,
    [
      seeded(1, ME, "across midnight", sunday + 17.5 * HOUR, 2),
      seeded(2, ME, "joined", now - 5 * HOUR, 1, { projectId: JOINED }),
      seeded(3, ME, "", now - 6 * HOUR, 1, { projectId: PUBLIC }),
      seeded(4, ME, "first hour", now - 30 * DAY + HOUR, 1),
      seeded(5, ME, "too old", now - 30 * DAY - 2 * HOUR, 1),
      seeded(6, OTHER, "", now - 2 * HOUR, 1),
      seeded(7, OTHER, "public", now - 4 * HOUR, 1, { projectId: PUBLIC }),
    ],
    { timeZone: "Asia/Kolkata" },
  );
  twin.require({ forceProjects: true, forceDescription: true });
  await twin.backfill();
  const page = await twin.page();
  assert.equal(
    page[0],
    "This workspace requires project, description on each entry.",
  );
  assert.ok(
    page.includes(
      iso(sunday + 17.5 * HOUR) + " · across midnight · missing project",
    ),
    page.join("\n"),
  );
  // Latest first.
  assert.deepEqual(await twin.listed(), [
    "No description: description",
    "across midnight: project",
    "first hour: project",
  ]);
  assert.deepEqual(await twin.listed({ user: OTHER }), [
    "No description: project, description",
  ]);
  assert.deepEqual((await twin.settingsPage()).slice(1), [
    "4 entries miss a required field.",
    `User ${ME}: 3`,
    `User ${OTHER}: 1`,
  ]);
});

test("Saving an entry with the missing field takes it off the list, and clearing the field again puts it back", async (t) => {
  const entry = seeded(1, ME, "Call", Date.now() - 3 * HOUR, 1);
  const twin = await open(t, [entry]);
  twin.require({ forceTags: true });
  // The second round sends exactly the same entry as the first.
  for (const round of [1, 2]) {
    await twin.before("forceTags", () => twin.save(entry, { tagIds: [] }));
    await twin.clock.advance(61_000);
    assert.deepEqual(await twin.listed(), ["Call: tag"], `round ${round}`);
    await twin.save(entry, { tagIds: [TAG] });
    assert.deepEqual(await twin.listed(), [], `round ${round}`);
  }
});

test("A deleted entry leaves the list and a restored one returns, each time", async (t) => {
  const entry = seeded(1, ME, "Call", Date.now() - 3 * HOUR, 1);
  const twin = await open(t, [entry]);
  twin.require({ forceProjects: true });
  await twin.backfill();
  for (const round of [1, 2]) {
    await twin.remove(entry);
    assert.deepEqual(await twin.listed(), [], `delete ${round}`);
    await twin.clock.act("timeEntries.restore", { timeEntryId: entry.id });
    assert.deepEqual(await twin.listed(), ["Call: project"], `back ${round}`);
  }
  // Clockify sends an old deletion again.
  const deletion = twin.clock.events.find(
    ({ eventType }) => eventType === "TIME_ENTRY_DELETED",
  );
  // A refusal of the add-on or a failure of Clockify says nothing about the entry, so the deletion must come again.
  for (const kind of ["expired-token", "server-error"] as const) {
    twin.clock.inject({
      kind,
      operation: "timeEntries.get",
      caller: "addon",
      remaining: 100,
    });
    const refused = await twin.clock.sendWebhook(
      "TIME_ENTRY_DELETED",
      JSON.parse(deletion!.requestBody),
    );
    assert.equal(refused.status, 500, kind);
    twin.clock.clearFaults();
    assert.deepEqual(await twin.listed(), ["Call: project"], kind);
  }
  const again = await twin.clock.sendWebhook(
    "TIME_ENTRY_DELETED",
    JSON.parse(deletion!.requestBody),
  );
  assert.ok(again.ok);
  assert.deepEqual(await twin.listed(), ["Call: project"]);
});

test("A deletion that arrives late or again does not hide an entry that was restored", async (t) => {
  const entry = seeded(1, ME, "Call", Date.now() - 3 * HOUR, 1);
  const twin = await open(t, [entry]);
  twin.require({ forceProjects: true });
  await twin.backfill();
  await twin.delayed(() => twin.remove(entry));
  const deletion = twin.clock.events.at(-1);
  assert.equal(deletion?.eventType, "TIME_ENTRY_DELETED");
  await twin.clock.act("timeEntries.restore", { timeEntryId: entry.id });
  await twin.clock.advance(61_000);
  assert.deepEqual(await twin.listed(), ["Call: project"]);
  const again = await twin.clock.sendWebhook(
    "TIME_ENTRY_DELETED",
    JSON.parse(deletion.requestBody),
  );
  assert.equal(again.status, 204);
  assert.deepEqual(await twin.listed(), ["Call: project"]);
  await twin.remove(entry);
  assert.deepEqual(await twin.listed(), []);
});

/** `arm(act)` does `act` once, during the next read of `entry`. */
function onNextRead(entry: Seed) {
  let armed: (() => unknown) | undefined;
  return {
    arm: (act: () => unknown) => {
      armed = act;
    },
    armed: () => armed !== undefined,
    during: ({ method, url }: Request) => {
      if (!armed || method !== "GET" || !url.endsWith("/" + entry.id)) return;
      const act = armed;
      armed = undefined;
      return act();
    },
  };
}

test("An entry that Clockify still returns after its deletion leaves the list with the next backfill", async (t) => {
  const entry = seeded(1, ME, "Call", Date.now() - 3 * HOUR, 1);
  const trailing = onNextRead(entry);
  const twin = await open(t, [entry], { during: trailing.during });
  twin.require({ forceProjects: true });
  await twin.backfill();
  trailing.arm(() => Response.json(entry));
  await twin.remove(entry);
  assert.equal(trailing.armed(), false);
  assert.deepEqual(await twin.listed(), ["Call: project"]);
  // A webhook outranks a backfill for one minute (see the README).
  await twin.clock.advance(61_000);
  await twin.backfill();
  assert.deepEqual(await twin.listed(), []);
});

test("An entry that Clockify does not return right after its restore is listed by the next backfill", async (t) => {
  const entry = seeded(1, ME, "Call", Date.now() - 3 * HOUR, 1);
  const trailing = onNextRead(entry);
  const twin = await open(t, [entry], { during: trailing.during });
  twin.require({ forceProjects: true });
  await twin.backfill();
  await twin.remove(entry);
  trailing.arm(notFound);
  await twin.clock.act("timeEntries.restore", { timeEntryId: entry.id });
  assert.equal(trailing.armed(), false);
  assert.deepEqual(await twin.listed(), []);
  // A webhook outranks a backfill for one minute (see the README).
  await twin.advance(61_000);
  await twin.backfill();
  assert.deepEqual(await twin.listed(), ["Call: project"]);
});

test("A restored entry that Clockify does not return and that has a tag is not reported without one", async (t) => {
  const twin = await open(t, []);
  twin.require({ forceTags: true });
  const reply = await twin.clock.sendWebhook(
    "TIME_ENTRY_RESTORED",
    recorded({ tags: [RECORDED_TAG] }),
  );
  assert.equal(reply.status, 204);
  assert.deepEqual(await twin.listed(), []);
});

test("An entry that is deleted while the add-on reads it for a restore is not listed", async (t) => {
  const entry = seeded(1, ME, "Call", Date.now() - 3 * HOUR, 1);
  const overlap = onNextRead(entry);
  const twin = await open(t, [entry], { during: overlap.during });
  twin.require({ forceProjects: true });
  await twin.backfill();
  await twin.remove(entry);
  overlap.arm(async () => {
    // The deletion comes some milliseconds after the restore.
    await new Promise((resolve) => setTimeout(resolve, 20));
    await twin.remove(entry);
  });
  await twin.clock.act("timeEntries.restore", { timeEntryId: entry.id });
  assert.equal(overlap.armed(), false);
  assert.deepEqual(await twin.listed(), []);
});

test("Both parts of a split entry and a stopped timer each count as a change", async (t) => {
  const entry = seeded(1, ME, "Call", Date.now() - 3 * HOUR, 1);
  const timer = seeded(2, ME, "Running", Date.now() - HOUR, null);
  const twin = await open(t, [entry, timer]);
  const { record } = await twin.clock.act("timeEntries.split", {
    timeEntryId: entry.id,
    at: iso(Date.parse(entry.timeInterval.start) + HOUR / 2),
  });
  // Clockify reports the first part as updated and the second as new (measured 2026-12-22). The emulator sends only
  // TIME_ENTRY_SPLIT, which the add-on does not follow.
  const [first, second] = record as Seed[];
  for (const [event, part] of [
    ["TIME_ENTRY_UPDATED", first!],
    ["NEW_TIME_ENTRY", second!],
  ] as const) {
    const { id, description, projectId, timeInterval } = part;
    const body = recorded({ id, description, projectId, timeInterval });
    assert.equal((await twin.clock.sendWebhook(event, body)).status, 204);
  }
  assert.equal((await twin.page())[1], "Entry changes received for you: 2.");
  const stopped = await twin.user("PATCH", `/user/${ME}/time-entries`, {
    end: iso(Date.now()),
  });
  assert.equal(stopped.status, 200, JSON.stringify(stopped.body));
  assert.equal((await twin.page())[1], "Entry changes received for you: 3.");
});

test("A webhook that Clockify sends twice counts as one change", async (t) => {
  const entry = seeded(1, ME, "Call", Date.now() - 3 * HOUR, 1);
  const twin = await open(t, [entry]);
  twin.require({ forceTags: true });
  await twin.save(entry, { description: "Call Ann", tagIds: [TAG] });
  const sent = twin.clock.events.at(-1);
  assert.ok(sent);
  const again = await twin.clock.sendWebhook(
    "TIME_ENTRY_UPDATED",
    JSON.parse(sent.requestBody),
    { idempotencyKey: sent.attempts[0]?.id ?? "" },
  );
  assert.equal(again.status, 204);
  assert.equal((await twin.page())[1], "Entry changes received for you: 1.");
  assert.deepEqual(await twin.listed(), []);
});

test("A webhook that Clockify repeats after a backfill counts as one change", async (t) => {
  const entry = seeded(1, ME, "Call", Date.now() - 3 * HOUR, 1);
  const twin = await open(t, [entry]);
  twin.require({ forceTags: true });
  await twin.save(entry, { description: "Call Ann", tagIds: [TAG] });
  const sent = twin.clock.events.at(-1);
  assert.ok(sent);
  // A webhook outranks a backfill for one minute (see the README).
  await twin.advance(61_000);
  await twin.backfill();
  const again = await twin.clock.sendWebhook(
    "TIME_ENTRY_UPDATED",
    JSON.parse(sent.requestBody),
  );
  assert.equal(again.status, 204);
  assert.equal((await twin.page())[1], "Entry changes received for you: 1.");
  assert.deepEqual(await twin.listed(), []);
});

test("A repeated webhook of an entry that a backfill found deleted does not count and does not list the entry", async (t) => {
  const entry = seeded(1, ME, "Call", Date.now() - 3 * HOUR, 1);
  const twin = await open(t, [entry]);
  await twin.before("forceTags", () => twin.save(entry, { tagIds: [] }));
  await twin.clock.advance(61_000);
  assert.deepEqual(await twin.listed(), ["Call: tag"]);
  const sent = twin.clock.events.at(-1);
  assert.ok(sent);
  // The entry goes from Clockify without a webhook.
  const { entries } = twin.clock.state;
  entries.splice(
    entries.findIndex(({ id }) => id === entry.id),
    1,
  );
  await twin.advance(61_000);
  await twin.backfill();
  assert.deepEqual(await twin.listed(), []);
  await twin.clock.sendWebhook(
    "TIME_ENTRY_UPDATED",
    JSON.parse(sent.requestBody),
  );
  assert.equal((await twin.page())[1], "Entry changes received for you: 1.");
  assert.deepEqual(await twin.listed(), []);
});

test("A change back to an earlier state counts, and so does the repeat of a delivery that is not the last one", async (t) => {
  const entry = seeded(1, ME, "Call", Date.now() - 3 * HOUR, 1);
  const twin = await open(t, [entry]);
  await twin.save(entry, { description: "A" });
  const first = twin.clock.events.at(-1);
  assert.ok(first);
  await twin.save(entry, { description: "B" });
  await twin.save(entry, { description: "A" });
  assert.equal((await twin.page())[1], "Entry changes received for you: 3.");
  await twin.save(entry, { description: "B" });
  await twin.clock.sendWebhook(
    "TIME_ENTRY_UPDATED",
    JSON.parse(first.requestBody),
  );
  // Four changes and one repeat of an older delivery: the README calls the number approximate.
  assert.equal((await twin.page())[1], "Entry changes received for you: 5.");
});

test("An older change that arrives after a newer one does not replace it", async (t) => {
  const entry = seeded(1, ME, "Call", Date.now() - 3 * HOUR, 1);
  const twin = await open(t, [entry]);
  await twin.before("forceTags", () => twin.save(entry, { tagIds: [] }));
  await twin.save(entry, { tagIds: [TAG] });
  assert.deepEqual(await twin.listed(), []);
  await twin.clock.advance(61_000);
  assert.equal(twin.clock.events[0]?.status, "SUCCEEDED");
  assert.deepEqual(await twin.listed(), []);
});

test("A change that arrives after the entry was deleted does not bring it back", async (t) => {
  const entry = seeded(1, ME, "Call", Date.now() - 3 * HOUR, 1);
  const twin = await open(t, [entry]);
  await twin.before("forceTags", () =>
    twin.save(entry, { description: "Call Ann" }),
  );
  await twin.remove(entry);
  assert.deepEqual(await twin.listed(), []);
  await twin.clock.advance(61_000);
  assert.equal(twin.clock.events[0]?.status, "SUCCEEDED");
  assert.deepEqual(await twin.listed(), []);
});

test("An entry that is deleted while the add-on reads it for an edit is not listed", async (t) => {
  const entry = seeded(1, ME, "Call", Date.now() - 3 * HOUR, 1);
  let deleteNow: (() => Promise<void>) | undefined;
  const twin = await open(t, [entry], {
    during: async ({ url }) => {
      if (deleteNow && url.endsWith("/time-entries/" + entry.id)) {
        const act = deleteNow;
        deleteNow = undefined;
        await act();
      }
    },
  });
  await twin.before("forceTags", () =>
    twin.save(entry, { description: "Call Ann" }),
  );
  let deleted = 0;
  deleteNow = async () => {
    // The deletion comes some milliseconds after the edit.
    await new Promise((resolve) => setTimeout(resolve, 20));
    await twin.remove(entry);
    deleted += 1;
  };
  await twin.clock.advance(61_000);
  assert.equal(deleted, 1);
  assert.ok(twin.clock.events.every(({ status }) => status === "SUCCEEDED"));
  assert.deepEqual(await twin.listed(), []);
});

test("An entry that Clockify does not return yet is judged by the tags and the task of its delivery", async (t) => {
  const twin = await open(t, []);
  twin.require({ forceTags: true, forceTasks: true });
  const send = async (id: string, fields: object) => {
    // The emulator does not have the entry and answers the add-on's read with Clockify's 400 for a missing entry.
    const body = recorded({ id: id.padStart(24, "d"), ...fields });
    const reply = await twin.clock.sendWebhook("TIME_ENTRY_UPDATED", body);
    assert.equal(reply.status, 204);
  };
  await send("1", { tags: [RECORDED_TAG], task: RECORDED_TASK });
  assert.deepEqual(await twin.listed(), []);
  await send("2", { description: "Tag only", tags: [RECORDED_TAG] });
  assert.deepEqual(await twin.listed(), ["Tag only: task"]);
});

test("After the workspace changes its required fields, a backfill checks every entry again", async (t) => {
  const now = Date.now();
  const twin = await open(t, []);
  const created = await twin.user("POST", "/time-entries", {
    start: iso(now - 3 * HOUR),
    end: iso(now - 2 * HOUR),
    description: "Call",
  });
  assert.equal(created.status, 201);
  assert.deepEqual(await twin.listed(), []);
  twin.require({ forceProjects: true });
  // A webhook outranks a backfill for one minute (see the README), so the admin presses the button after that.
  await twin.advance(61_000);
  assert.deepEqual(await twin.listed(), []);
  await twin.backfill();
  assert.deepEqual(await twin.listed(), ["Call: project"]);
  // A field that the workspace no longer requires leaves the list without a backfill.
  twin.require({ forceProjects: false });
  assert.deepEqual(await twin.listed(), []);
  assert.equal(
    (await twin.settingsPage())[1],
    "0 entries miss a required field.",
  );
});

test("A backfill removes entries that were deleted while the add-on was switched off", async (t) => {
  const now = Date.now();
  const gone = seeded(1, ME, "Gone", now - 3 * HOUR, 1);
  const twin = await open(t, [gone, seeded(2, ME, "Kept", now - 5 * HOUR, 1)]);
  twin.require({ forceProjects: true });
  await twin.backfill();
  await twin.clock.sendLifecycle("STATUS_CHANGED", { status: "INACTIVE" });
  await twin.remove(gone);
  await twin.clock.sendLifecycle("STATUS_CHANGED", { status: "ACTIVE" });
  await twin.backfill();
  assert.deepEqual(await twin.listed(), ["Kept: project"]);
});

test("A running timer is not listed, neither by a backfill nor after a change", async (t) => {
  const timer = seeded(1, ME, "Running", Date.now() - HOUR, null);
  const twin = await open(t, [timer]);
  twin.require({ forceProjects: true });
  await twin.backfill();
  assert.deepEqual(await twin.listed(), []);
  await twin.before("forceProjects", () =>
    twin.save(timer, { description: "Still running" }),
  );
  await twin.clock.advance(61_000);
  assert.equal((await twin.page())[1], "Entry changes received for you: 1.");
  assert.deepEqual(await twin.listed(), []);
});

test("A member sees only their own entries and cannot open the settings page or start a backfill", async (t) => {
  const now = Date.now();
  const twin = await open(t, [
    seeded(1, ME, "Mine", now - 3 * HOUR, 1),
    seeded(2, OTHER, "Theirs", now - 4 * HOUR, 1),
  ]);
  twin.require({ forceProjects: true });
  await twin.backfill();
  const member = { role: "member", user: OTHER } as const;
  assert.deepEqual(await twin.listed(member), ["Theirs: project"]);
  const settings = await twin.clock.sendComponent("/settings", member);
  assert.equal(settings.status, 403);
  const start = await twin.call("/actions/backfill", {
    method: "POST",
    body: {},
    ...member,
  });
  assert.equal(start.status, 403);
  assert.equal((await twin.anonymous("/components/audit")).status, 401);
});

test("A backfill that Clockify interrupts keeps the earlier result, and the next one completes it", async (t) => {
  const now = Date.now();
  const entries = [seeded(1, ME, "Mine", now - 3 * HOUR, 1)];
  const twin = await open(t, entries);
  twin.require({ forceProjects: true });
  await twin.backfill();
  twin.clock.state.entries.push(seeded(2, OTHER, "Theirs", now - 4 * HOUR, 1));
  twin.clock.inject({
    kind: "expired-token",
    caller: "addon",
    operation: "timeEntries.listForUser",
    remaining: 1000,
  });
  await twin.backfill("failed");
  assert.deepEqual(await twin.listed(), ["Mine: project"]);
  twin.clock.clearFaults();
  await twin.backfill();
  assert.deepEqual(await twin.listed(), ["Mine: project"]);
  assert.deepEqual(await twin.listed({ user: OTHER }), ["Theirs: project"]);
});

test("A backfill keeps an entry that moves to an earlier page while it reads, and drops the one that was deleted", async (t) => {
  const now = Date.now();
  // One entry for each hour, newest first: entries 1 to 200 are page 1, and entries 201 to 251 are page 2.
  const entries = Array.from({ length: 251 }, (_, i) =>
    seeded(i + 1, ME, `Entry ${i + 1}`, now - (i + 2) * HOUR, 1),
  );
  let shift = false;
  const twin = await open(t, entries, {
    during: async ({ url }) => {
      if (shift && url.includes(`/user/${ME}/time-entries`)) {
        shift = false;
        await twin.remove(entries[0]!);
      }
    },
  });
  twin.require({ forceProjects: true });
  await twin.backfill();
  assert.equal((await twin.settingsPage()).at(-1), `User ${ME}: 251`);
  shift = true;
  await twin.backfill();
  assert.equal(shift, false);
  assert.equal((await twin.settingsPage()).at(-1), `User ${ME}: 250`);
});

test("A backfill keeps an entry that is restored while the backfill reads it", async (t) => {
  const entry = seeded(1, ME, "Call", Date.now() - 3 * HOUR, 1);
  const restore = onNextRead(entry);
  const twin = await open(t, [entry], { during: restore.during });
  twin.require({ forceProjects: true });
  await twin.backfill();
  // The entry goes from Clockify without a webhook.
  const { entries } = twin.clock.state;
  entries.splice(
    entries.findIndex(({ id }) => id === entry.id),
    1,
  );
  restore.arm(async () => {
    twin.clock.state.entries.push(entry);
    const reply = await twin.clock.sendWebhook("TIME_ENTRY_RESTORED", entry);
    assert.equal(reply.status, 204);
  });
  await twin.backfill();
  assert.equal(restore.armed(), false);
  assert.deepEqual(await twin.listed(), ["Call: project"]);
});
