import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { startTwin } from "./twin.js";

// These tests check the promise of the add-on (its pages, spec and README) from outside. They were
// written before their author read the handlers.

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
    id: number.toString(16).padStart(24, "a"),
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

type Seed = ReturnType<typeof seeded>;

async function open(
  t: TestContext,
  entries: Seed[],
  options: { timeZone?: string } = {},
) {
  // The add-on reads the real clock, so the emulator starts at the same instant.
  const twin = await startTwin(t, {
    now: new Date().toISOString(),
    seed: { entries },
    ...options,
  });
  const { clock, user, call, server } = twin;
  // The emulator seeds one entry for each user; these tests count only their own.
  for (const { id } of Object.values(clock.fixtures.entries)) {
    const found = clock.state.entries.findIndex((entry) => entry.id === id);
    clock.state.entries.splice(found, 1);
  }
  const paragraphs = async (path: string, viewer = {}) => {
    const response = await clock.sendComponent(path, viewer);
    assert.equal(response.status, 200, path);
    return [...(await response.text()).matchAll(/<p>(.*?)<\/p>/g)].map(
      (match) => match[1],
    );
  };
  return {
    ...twin,
    /** Switch the workspace's required fields, as an admin does in Clockify's settings. */
    require: (settings: Record<string, boolean>) =>
      clock.configure({ settings }),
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
      const jobs = server.addon.jobs.forInstallation(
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
      change: { description?: string; tagIds?: string[] },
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
    /** Clockify fails for the add-on while `change` is delivered, so that delivery comes again later. */
    delayed: async (change: () => Promise<void>) => {
      clock.inject({ kind: "server-error", caller: "addon", remaining: 1000 });
      await change();
      clock.clearFaults();
      assert.equal(clock.events.at(-1)?.status, "RETRYING");
    },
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
    await twin.save(entry, { tagIds: [] });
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

test("A webhook that Clockify sends twice counts as one change", async (t) => {
  const entry = seeded(1, ME, "Call", Date.now() - 3 * HOUR, 1);
  const twin = await open(t, [entry]);
  twin.require({ forceProjects: true });
  await twin.save(entry, { description: "Call Ann" });
  const sent = twin.clock.events.at(-1);
  assert.ok(sent);
  const again = await twin.clock.sendWebhook(
    "TIME_ENTRY_UPDATED",
    JSON.parse(sent.requestBody),
    { idempotencyKey: sent.attempts[0]?.id ?? "" },
  );
  assert.equal(again.status, 204);
  assert.equal((await twin.page())[1], "Entry changes received for you: 1.");
  assert.deepEqual(await twin.listed(), ["Call Ann: project"]);
});

test("An older change that arrives after a newer one does not replace it", async (t) => {
  const entry = seeded(1, ME, "Call", Date.now() - 3 * HOUR, 1);
  const twin = await open(t, [entry]);
  twin.require({ forceTags: true });
  await twin.delayed(() => twin.save(entry, { tagIds: [] }));
  await twin.save(entry, { tagIds: [TAG] });
  assert.deepEqual(await twin.listed(), []);
  await twin.clock.advance(61_000);
  assert.equal(twin.clock.events[0]?.status, "SUCCEEDED");
  assert.deepEqual(await twin.listed(), []);
});

test("A change that arrives after the entry was deleted does not bring it back", async (t) => {
  const entry = seeded(1, ME, "Call", Date.now() - 3 * HOUR, 1);
  const twin = await open(t, [entry]);
  twin.require({ forceTags: true });
  await twin.delayed(() => twin.save(entry, { description: "Call Ann" }));
  // The emulator answers 501 when the add-on reads an entry deleted through its API. Clockify answers 400, "Time entry
  // doesn't belong to Workspace", as the emulator does for an entry it never had. So drop the entry and send the event.
  const [late] = twin.clock.events;
  assert.ok(late);
  const { entries } = twin.clock.state;
  entries.splice(
    entries.findIndex(({ id }) => id === entry.id),
    1,
  );
  const event = await twin.clock.sendWebhook(
    "TIME_ENTRY_DELETED",
    JSON.parse(late.requestBody),
  );
  assert.equal(event.status, 204);
  assert.deepEqual(await twin.listed(), []);
  await twin.clock.advance(61_000);
  assert.equal(twin.clock.events[0]?.status, "SUCCEEDED");
  assert.deepEqual(await twin.listed(), []);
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
  const real = Date.now.bind(Date);
  t.mock.method(Date, "now", () => real() + 61_000);
  await twin.backfill();
  assert.deepEqual(await twin.listed(), ["Call: project"]);
  twin.require({ forceProjects: false });
  await twin.backfill();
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
  await twin.save(timer, { description: "Still running" });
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
