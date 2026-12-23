import { ClockifyApiError } from "@apet97/clockify115-sdk";
import { BadRequestError, InternalServerError } from "@apet97/clockify115-sdk/errors";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { afterEach, describe, expect, expectTypeOf, it, onTestFinished, vi } from "vitest";
import { AddonDefinitionError, defineAddon, defineProjection, webhook } from "../src/define";
import { InstallationRemoved } from "../src/define/context";
import { openKit } from "../src/define/kit";
import {
  decide,
  entryRow,
  observe,
  type EntryRow,
  type Observation,
  type StoredEntry,
} from "../src/define/projection-rules";
import { applyDelivery, migrateProjections, reconcileProjection } from "../src/define/projections";
import { JobFenceError } from "../src/jobs";
import { initializeClockifyStores } from "../src/stores/schema";
import { sql, type SqlDatabase, type SqlStatement } from "../src/stores/sql";
import { createSqliteDatabase } from "../src/stores/sqlite";
import { countedD1 } from "./counted-d1";
import { projectionRowTests } from "./projection-rows";

const USER = "0000000000000000000000a1";
const OTHER_USER = "0000000000000000000000a2";
const LEFT_USER = "0000000000000000000000a3";
const PROJECT = "0000000000000000000000b1";
const ENTRY = "0000000000000000000000e1";

/** IDs that sort in creation order, so the list pages are stable. */
const idOf = (index: number) => (0xe000 + index).toString(16).padStart(24, "0");

/** A time entry as `timeEntries.get` and the entry list return it. */
function entry(id: string, change: Record<string, unknown> = {}) {
  return {
    id,
    userId: USER,
    projectId: PROJECT,
    billable: true,
    description: "Work",
    timeInterval: { start: "2026-03-02T09:00:00Z", end: "2026-03-02T10:00:00Z" },
    ...change,
  };
}

const row = (change: Partial<EntryRow> = {}): EntryRow => ({
  id: ENTRY,
  userId: USER,
  startedAt: Date.parse("2026-03-02T09:00:00Z"),
  endedAt: Date.parse("2026-03-02T10:00:00Z"),
  projectId: PROJECT,
  billable: true,
  ...change,
});
const stored = (at: number, change?: Partial<EntryRow>): StoredEntry => ({
  at,
  gone: false,
  row: row(change),
});
const present = (at: number, change?: Partial<EntryRow>): Observation => ({
  at,
  kind: "present",
  row: row(change),
});

describe("the rule that decides each projection write", () => {
  it("keeps the stored row when an older observation arrives after a newer one", () => {
    expect(decide(stored(20, { billable: false }), present(10))).toEqual({ kind: "keep" });
  });

  it("replaces the stored row with a newer observation that differs", () => {
    expect(decide(stored(10), present(20, { billable: false }))).toEqual({
      kind: "put",
      at: 20,
      row: row({ billable: false }),
    });
  });

  it("writes nothing for the same observation twice", () => {
    expect(decide(undefined, present(10))).toEqual({ kind: "put", at: 10, row: row() });
    expect(decide(stored(10), present(10))).toEqual({ kind: "keep" });
  });

  it("moves the time of a row or a tombstone that a newer observation finds right", () => {
    expect(decide(stored(10), present(12))).toEqual({ kind: "seen", at: 12 });
    const gone = { at: 10, gone: true } as const;
    expect(decide(gone, { at: 12, kind: "absent" })).toEqual({ kind: "seen", at: 12 });
    expect(decide(gone, { at: 10, kind: "absent" })).toEqual({ kind: "keep" });
  });

  it("turns a row into a tombstone, and keeps the tombstone against an older read of the entry", () => {
    expect(decide(stored(10), { at: 20, kind: "absent" })).toEqual({ kind: "tombstone", at: 20 });
    expect(decide({ at: 20, gone: true }, present(10))).toEqual({ kind: "keep" });
  });

  it("stores a tombstone for an entry it never held, so an older list cannot add it", () => {
    expect(decide(undefined, { at: 20, kind: "absent" })).toEqual({ kind: "tombstone", at: 20 });
  });

  it("brings a restored entry back over its tombstone", () => {
    expect(decide({ at: 20, gone: true }, present(30))).toEqual({
      kind: "put",
      at: 30,
      row: row(),
    });
  });

  it("stores the end of a running timer that stopped", () => {
    const end = Date.parse("2026-03-02T11:30:00Z");
    expect(decide(stored(10, { endedAt: null }), present(20, { endedAt: end }))).toEqual({
      kind: "put",
      at: 20,
      row: row({ endedAt: end }),
    });
  });
});

describe("what a read says about its entry", () => {
  const scope = { running: true };

  it("takes an entry that Clockify no longer has as absent", () => {
    expect(observe(undefined, scope, 5)).toEqual({ at: 5, kind: "absent" });
  });

  it("takes the entry it read as present", () => {
    expect(observe(row(), scope, 5)).toEqual(present(5));
  });

  it("treats a running timer and an entry before the window as absent when the scope leaves them out", () => {
    expect(observe(row({ endedAt: null }), { running: false }, 5)).toEqual({
      at: 5,
      kind: "absent",
    });
    expect(observe(row(), { running: true, from: row().startedAt + 1 }, 5)).toEqual({
      at: 5,
      kind: "absent",
    });
    expect(observe(row(), { running: true, from: row().startedAt }, 5)).toEqual(present(5));
  });
});

describe("a time entry as a row", () => {
  it("keeps the declared fields only, with epoch milliseconds and null for a running timer", () => {
    expect(
      entryRow(entry(ENTRY, { timeInterval: { start: "2026-03-02T09:00:00Z", end: null } }), [
        "billable",
      ]),
    ).toEqual({
      id: ENTRY,
      userId: USER,
      startedAt: Date.parse("2026-03-02T09:00:00Z"),
      endedAt: null,
      billable: true,
    });
  });

  it("reads a missing project, task and description as null and empty text", () => {
    expect(
      entryRow({ id: ENTRY, userId: USER, timeInterval: { start: "2026-03-02T09:00:00Z" } }, [
        "projectId",
        "taskId",
        "billable",
        "description",
      ]),
    ).toMatchObject({ projectId: null, taskId: null, billable: false, description: "" });
  });

  it("refuses a record without its ID, user or start", () => {
    expect(() => entryRow({ id: ENTRY, userId: USER, timeInterval: {} }, [])).toThrow(TypeError);
    expect(() =>
      entryRow({ userId: USER, timeInterval: { start: "2026-03-02T09:00:00Z" } }, []),
    ).toThrow(TypeError);
  });
});

it("starts after a change of its fields, once a migration of the add-on adds the column", async () => {
  const db = createSqliteDatabase(":memory:");
  onTestFinished(() => db.close());
  const [before, after] = (["projectId", "billable"] as const).map((_, index, all) =>
    defineProjection({
      name: "entries",
      source: "timeEntries",
      fields: all.slice(0, index + 1),
      running: true,
    }),
  );
  await migrateProjections(db, "projection-test", [before!]);
  await migrateProjections(db, "projection-test", [after!]);
  await db.run(sql("ALTER TABLE entries ADD COLUMN billable INTEGER NOT NULL DEFAULT 0"));
  await expect(after!.rows({ db, workspaceId: "W" })).resolves.toEqual([]);
});

const entries = defineProjection({
  name: "entries",
  source: "timeEntries",
  fields: ["projectId", "billable"],
  running: true,
});

/**
 * Two workspaces that installed the add-on, Clockify entries behind the three operations a projection calls, and the
 * add-on's database.
 */
async function workspace(projection = entries) {
  const db = createSqliteDatabase(":memory:");
  onTestFinished(() => db.close());
  const { installations } = await initializeClockifyStores(db);
  const addonId = "addon-1";
  for (const workspaceId of ["workspace-a", "workspace-b"])
    await installations.save({
      workspaceId,
      addonId,
      installedAt: 1,
      addonUserId: USER,
      asUser: USER,
      apiUrl: "https://api.example.invalid",
      backendUrl: "https://backend.example.invalid",
      authToken: "installation-fixture",
      webhooks: [],
    });
  await openKit(
    db,
    () => clock,
    async () => true,
    () => {},
  );
  await migrateProjections(db, "projection-test", [projection]);
  const held = new Map<string, ReturnType<typeof entry>>();
  const users = [USER, OTHER_USER];
  const failing: { page?: number } = {};
  const clockify = {
    users: {
      list: async () => users.map((id) => ({ id })),
    },
    timeEntries: {
      async get({ timeEntryId }: { timeEntryId: string }) {
        const found = held.get(timeEntryId);
        if (!found)
          throw new BadRequestError({
            code: 501,
            message: "Time entry doesn't belong to Workspace",
          });
        return structuredClone(found);
      },
      async listForUser(request: { userId: string; page: number; "page-size": number }) {
        if (request.page === failing.page) throw new Error("The page failed.");
        const size = request["page-size"];
        return [...held.values()]
          .filter((item) => item.userId === request.userId)
          .slice((request.page - 1) * size, request.page * size)
          .map((item) => structuredClone(item));
      },
    },
  };
  // A test sets `racing.write` to make another change land just before the next write of the code under test.
  const racing: { write?: () => Promise<unknown> } = {};
  const race = async () => {
    const { write } = racing;
    racing.write = undefined;
    await write?.();
  };
  const watched: SqlDatabase = {
    dialect: db.dialect,
    async run(statement) {
      if (/^(INSERT|UPDATE)/.test(statement.sql)) await race();
      return db.run(statement);
    },
    atomic: (statements) => db.atomic(statements),
  };
  const at = (workspaceId: string) => ({
    db: watched,
    workspaceId,
    addonId,
    now: () => clock,
    clockify,
    async fencedAtomic(statements: readonly SqlStatement[]) {
      await race();
      return db.atomic(statements);
    },
    progress: async () => {},
  });
  const delivery = (to: ReturnType<typeof at>, event: string, id = ENTRY, age = 0) => ({
    ...to,
    event,
    payload: { id },
    receivedAt: clock - age,
  });
  const ctx = at("workspace-a");
  return {
    db,
    users,
    held,
    failing,
    racing,
    clockify,
    ctx,
    at,
    delivery,
    /** A delivery of `event` to the add-on. `age` is the time since its first attempt arrived. */
    deliver: (event: string, id = ENTRY, age = 0) =>
      applyDelivery(projection, delivery(ctx, event, id, age)),
    reconcile: () => reconcileProjection(projection, ctx as never),
    rows: () => projection.rows(ctx),
    /** What an uninstall does: the installation goes, then every row of the workspace. */
    async uninstall() {
      const { workspaceId } = ctx;
      await installations.delete({ workspaceId, addonId });
      await db.run(sql(`DELETE FROM ${projection.name} WHERE workspace_id = ?`, [workspaceId]));
    },
  };
}

const NOW = Date.parse("2026-03-10T12:00:00Z");
/** The add-on's clock in these tests: what the context's `now()` answers. */
let clock = NOW;
/** Set the clock a projection reads. */
function clockAt(ms: number) {
  clock = ms;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a projection applies webhook deliveries", () => {
  it("stores the entry as Clockify holds it when a delivery arrives", async () => {
    const { held, deliver, rows } = await workspace();
    clockAt(NOW);
    held.set(ENTRY, entry(ENTRY));
    const change = await deliver("NEW_TIME_ENTRY");
    const expected = {
      id: ENTRY,
      userId: USER,
      startedAt: Date.parse("2026-03-02T09:00:00Z"),
      endedAt: Date.parse("2026-03-02T10:00:00Z"),
      projectId: PROJECT,
      billable: true,
    };
    expect(await rows()).toEqual([expected]);
    expect(change).toEqual({ before: undefined, after: expected });
  });

  it("keeps the newer state when the older of two reads is written last", async () => {
    const { held, clockify, deliver, rows } = await workspace();
    held.set(ENTRY, entry(ENTRY, { billable: true }));
    // The first delivery reads the old state and then waits before it writes.
    const read = clockify.timeEntries.get;
    let release = () => {};
    const waiting = new Promise<void>((resolve) => (release = resolve));
    clockify.timeEntries.get = async (request) => {
      const old = await read(request);
      await waiting;
      return old;
    };
    clockAt(NOW);
    const first = deliver("TIME_ENTRY_UPDATED");
    // The entry changes, and a second delivery reads and stores the new state.
    clockify.timeEntries.get = read;
    held.set(ENTRY, entry(ENTRY, { billable: false }));
    clockAt(NOW + 1_000);
    await deliver("TIME_ENTRY_UPDATED");
    release();
    await first;
    expect(await rows()).toMatchObject([{ id: ENTRY, billable: false }]);
  });

  it("decides again when another delivery changed the row between its read of the table and its write", async () => {
    const { held, racing, deliver, rows } = await workspace();
    held.set(ENTRY, entry(ENTRY, { billable: true }));
    clockAt(NOW);
    await deliver("NEW_TIME_ENTRY");
    // The first delivery read Clockify at NOW + 1 s. A second one, read at NOW + 2 s, is stored before the first writes.
    held.set(ENTRY, entry(ENTRY, { billable: false }));
    racing.write = async () => {
      held.set(ENTRY, entry(ENTRY, { billable: true, projectId: null }));
      clockAt(NOW + 2_000);
      await deliver("TIME_ENTRY_UPDATED");
    };
    clockAt(NOW + 1_000);
    const change = await deliver("TIME_ENTRY_UPDATED");
    expect(await rows()).toMatchObject([{ id: ENTRY, billable: true, projectId: null }]);
    expect(change.after).toMatchObject({ billable: true, projectId: null });
  });

  it("leaves no row behind when an uninstall overtakes it", async () => {
    for (const event of ["NEW_TIME_ENTRY", "TIME_ENTRY_UPDATED", "TIME_ENTRY_DELETED"]) {
      const { db, held, racing, deliver, uninstall } = await workspace();
      clockAt(NOW);
      held.set(ENTRY, entry(ENTRY));
      if (event !== "NEW_TIME_ENTRY") await deliver("NEW_TIME_ENTRY");
      if (event === "TIME_ENTRY_DELETED") held.delete(ENTRY);
      clockAt(NOW + 1_000);
      racing.write = uninstall;
      await expect(deliver(event), event).rejects.toThrow(InstallationRemoved);
      expect(await db.run(sql("SELECT id, gone FROM entries")), event).toEqual([]);
    }
  });

  it("keeps the row for the same delivery twice", async () => {
    const { db, held, deliver, rows } = await workspace();
    held.set(ENTRY, entry(ENTRY));
    clockAt(NOW);
    await deliver("NEW_TIME_ENTRY");
    clockAt(NOW + 5_000);
    const repeat = await deliver("NEW_TIME_ENTRY");
    expect(await rows()).toHaveLength(1);
    expect(repeat.before).toEqual(repeat.after);
    expect(await db.run(sql("SELECT observed_at FROM entries"))).toEqual([
      { observed_at: NOW + 5_000 },
    ]);
  });

  it("does not let an older read replace the row that a newer read found unchanged", async () => {
    const { held, clockify, deliver, rows } = await workspace();
    held.set(ENTRY, entry(ENTRY));
    clockAt(NOW);
    await deliver("NEW_TIME_ENTRY");
    // The entry leaves its project. A delivery reads that and waits before it writes.
    held.set(ENTRY, entry(ENTRY, { projectId: null }));
    const read = clockify.timeEntries.get;
    let release = () => {};
    const waiting = new Promise<void>((resolve) => (release = resolve));
    clockify.timeEntries.get = async (request) => {
      const old = await read(request);
      await waiting;
      return old;
    };
    clockAt(NOW + 10_000);
    const slow = deliver("TIME_ENTRY_UPDATED");
    // The entry returns to its project, and the read of the next delivery ends first.
    clockify.timeEntries.get = read;
    held.set(ENTRY, entry(ENTRY));
    clockAt(NOW + 20_000);
    await deliver("TIME_ENTRY_UPDATED");
    release();
    await slow;
    expect(await rows()).toMatchObject([{ id: ENTRY, projectId: PROJECT }]);
  });

  it("keeps a deleted entry deleted when a late update of it arrives", async () => {
    const { held, deliver, rows } = await workspace();
    held.set(ENTRY, entry(ENTRY));
    clockAt(NOW);
    await deliver("NEW_TIME_ENTRY");
    held.delete(ENTRY);
    clockAt(NOW + 1_000);
    const deleted = await deliver("TIME_ENTRY_DELETED");
    expect(deleted.before).toMatchObject({ id: ENTRY });
    expect(deleted.after).toBeUndefined();
    expect(await rows()).toEqual([]);
    clockAt(NOW + 2_000);
    await deliver("TIME_ENTRY_UPDATED");
    expect(await rows()).toEqual([]);
  });

  it("keeps the row when Clockify does not find the entry for a short time after a write", async () => {
    const { held, clockify, deliver, rows } = await workspace();
    held.set(ENTRY, entry(ENTRY));
    clockAt(NOW);
    await deliver("NEW_TIME_ENTRY");
    const read = clockify.timeEntries.get;
    let reads = 0;
    clockify.timeEntries.get = async (request) => {
      if (++reads === 1) throw new ClockifyApiError({ statusCode: 404 });
      return read(request);
    };
    clockAt(NOW + 1_000);
    await deliver("TIME_ENTRY_UPDATED");
    expect(reads).toBe(2);
    expect(await rows()).toHaveLength(1);
  });

  it("removes an entry that Clockify no longer has when another event than its deletion shows it", async () => {
    const { held, deliver, rows } = await workspace();
    held.set(ENTRY, entry(ENTRY));
    clockAt(NOW);
    await deliver("NEW_TIME_ENTRY");
    held.delete(ENTRY);
    clockAt(NOW + 1_000);
    expect(await deliver("TIME_ENTRY_UPDATED")).toMatchObject({
      before: { id: ENTRY },
      after: undefined,
    });
    expect(await rows()).toEqual([]);
  });

  it.each([
    [404, {}],
    [400, { code: 501, message: "Time entry doesn't belong to Workspace" }],
  ])("removes the entry of a delete delivery when its read answers %i %j", async (status, body) => {
    const { held, clockify, deliver, rows } = await workspace();
    held.set(ENTRY, entry(ENTRY));
    clockAt(NOW);
    await deliver("NEW_TIME_ENTRY");
    clockify.timeEntries.get = async () => {
      throw new ClockifyApiError({ statusCode: status, body });
    };
    clockAt(NOW + 1_000);
    const change = await deliver("TIME_ENTRY_DELETED");
    expect(change.after).toBeUndefined();
    expect(await rows()).toEqual([]);
  });

  it.each([401, 403, 429, 500])(
    "fails a delete delivery and keeps the row when the read answers %i",
    async (statusCode) => {
      const { held, clockify, deliver, rows } = await workspace();
      held.set(ENTRY, entry(ENTRY));
      clockAt(NOW);
      await deliver("NEW_TIME_ENTRY");
      const failure = new ClockifyApiError({ statusCode, message: "Refused." });
      clockify.timeEntries.get = async () => {
        throw failure;
      };
      clockAt(NOW + 1_000);
      await expect(deliver("TIME_ENTRY_DELETED")).rejects.toBe(failure);
      expect(await rows()).toHaveLength(1);
    },
  );

  it("reads a new entry again that Clockify does not find yet, and then lets Clockify send its delivery again", async () => {
    const { db, held, clockify, deliver, rows } = await workspace();
    const read = clockify.timeEntries.get;
    let reads = 0;
    clockify.timeEntries.get = (request) => {
      if (++reads === 3) held.set(ENTRY, entry(ENTRY));
      return read(request);
    };
    clockAt(NOW);
    await deliver("NEW_TIME_ENTRY");
    expect(await rows()).toMatchObject([{ id: ENTRY }]);
    expect(reads).toBe(3);
    reads = 3;
    await expect(deliver("NEW_TIME_ENTRY", idOf(1))).rejects.toThrow(BadRequestError);
    expect(reads).toBe(8);
    expect(await rows()).toHaveLength(1);
    // At the next attempt Clockify had time to show the entry, so somebody deleted it. An older list cannot add it.
    await deliver("NEW_TIME_ENTRY", idOf(1), 60_000);
    expect(reads).toBe(9);
    expect(await db.run(sql("SELECT id FROM entries WHERE gone = 1"))).toEqual([{ id: idOf(1) }]);
  }, 30_000);

  it("brings a restored entry back", async () => {
    const { held, deliver, rows } = await workspace();
    held.set(ENTRY, entry(ENTRY));
    clockAt(NOW);
    await deliver("NEW_TIME_ENTRY");
    held.delete(ENTRY);
    clockAt(NOW + 1_000);
    await deliver("TIME_ENTRY_DELETED");
    expect(await rows()).toEqual([]);
    held.set(ENTRY, entry(ENTRY));
    clockAt(NOW + 2_000);
    // Clockify reports an undone deletion with the old ID.
    await deliver("NEW_TIME_ENTRY");
    expect(await rows()).toMatchObject([{ id: ENTRY }]);
  });

  it("keeps a restored entry when its delete delivery arrives again", async () => {
    const { held, deliver, rows } = await workspace();
    held.set(ENTRY, entry(ENTRY));
    clockAt(NOW);
    await deliver("NEW_TIME_ENTRY");
    // Clockify sends the refused delete again after the restore.
    clockAt(NOW + 60_000);
    await deliver("TIME_ENTRY_DELETED");
    expect(await rows()).toMatchObject([{ id: ENTRY }]);
  });

  it("stores a running timer without an end, and its end when it stops", async () => {
    const { held, deliver, rows } = await workspace();
    held.set(ENTRY, entry(ENTRY, { timeInterval: { start: "2026-03-10T09:00:00Z", end: null } }));
    clockAt(NOW);
    await deliver("NEW_TIMER_STARTED");
    expect(await rows()).toMatchObject([{ id: ENTRY, endedAt: null }]);
    held.set(
      ENTRY,
      entry(ENTRY, {
        timeInterval: { start: "2026-03-10T09:00:00Z", end: "2026-03-10T09:45:00Z" },
      }),
    );
    clockAt(NOW + 1_000);
    await deliver("TIMER_STOPPED");
    expect(await rows()).toMatchObject([
      { id: ENTRY, endedAt: Date.parse("2026-03-10T09:45:00Z") },
    ]);
  });

  it("keeps a running timer out of a projection of finished entries until it stops", async () => {
    const finished = defineProjection({ name: "finished", source: "timeEntries", running: false });
    const { held, deliver, rows } = await workspace(finished as never);
    held.set(ENTRY, entry(ENTRY, { timeInterval: { start: "2026-03-10T09:00:00Z", end: null } }));
    clockAt(NOW);
    await deliver("NEW_TIMER_STARTED");
    expect(await rows()).toEqual([]);
    held.set(ENTRY, entry(ENTRY));
    clockAt(NOW + 1_000);
    await deliver("TIMER_STOPPED");
    expect(await rows()).toMatchObject([{ id: ENTRY }]);
  });

  it("fails the delivery on a read that a later attempt can pass, so that Clockify sends it again", async () => {
    const { held, clockify, deliver, rows } = await workspace();
    held.set(ENTRY, entry(ENTRY));
    clockify.timeEntries.get = async () => {
      throw new InternalServerError({ statusCode: 500, message: "Clockify is down." });
    };
    await expect(deliver("TIME_ENTRY_UPDATED")).rejects.toThrow(InternalServerError);
    clockify.timeEntries.get = async () => {
      throw new TypeError("fetch failed");
    };
    await expect(deliver("TIME_ENTRY_UPDATED")).rejects.toThrow("fetch failed");
    expect(await rows()).toEqual([]);
  });
});

/** Rows of a person that no list has, as after deletions that sent no event. */
const unlisted = (count: number, userId: string) =>
  Array.from({ length: count }, (_, index) =>
    sql(
      "INSERT INTO entries (workspace_id, id, user_id, started_at, ended_at, project_id, billable, observed_at, gone) VALUES ('workspace-a', ?, ?, 0, 1000, NULL, 0, 0, 0)",
      [idOf(0x1000 + index), userId],
    ),
  );

describe("a projection reconciles with complete lists", () => {
  it("adds missed entries, corrects changed ones and removes deleted ones", async () => {
    const { held, deliver, reconcile, rows } = await workspace();
    held.set(idOf(1), entry(idOf(1)));
    held.set(idOf(2), entry(idOf(2)));
    clockAt(NOW);
    await deliver("NEW_TIME_ENTRY", idOf(1));
    await deliver("NEW_TIME_ENTRY", idOf(2));
    // Three changes without a delivery: one entry more, one changed, one deleted.
    held.set(idOf(3), entry(idOf(3), { userId: OTHER_USER }));
    held.set(idOf(1), entry(idOf(1), { billable: false }));
    held.delete(idOf(2));
    clockAt(NOW + 60_000);
    expect(await reconcile()).toEqual({ users: 2, entries: 2, corrected: 3 });
    expect(await rows()).toMatchObject([
      { id: idOf(1), billable: false },
      { id: idOf(3), userId: OTHER_USER },
    ]);
    clockAt(NOW + 120_000);
    expect(await reconcile()).toMatchObject({ corrected: 0 });
  });

  it("deletes nothing when a page of the list fails", async () => {
    const { db, held, failing, reconcile, rows } = await workspace();
    // More than one page of 200, so the list has a second page that can fail.
    for (let index = 0; index < 205; index++) held.set(idOf(index), entry(idOf(index)));
    clockAt(NOW);
    await reconcile();
    expect(await rows()).toHaveLength(205);
    const before = await db.run(sql("SELECT * FROM entries ORDER BY id"));
    // Three entries of the first page are deleted in Clockify, and the second page fails.
    for (const index of [0, 1, 2]) held.delete(idOf(index));
    failing.page = 2;
    clockAt(NOW + 60_000);
    await expect(reconcile()).rejects.toMatchObject({
      message: expect.stringContaining("could not read the entries of user"),
      cause: { message: "The page failed." },
    });
    expect(await db.run(sql("SELECT * FROM entries ORDER BY id"))).toEqual(before);
    // The next complete list removes them.
    failing.page = undefined;
    clockAt(NOW + 120_000);
    expect(await reconcile()).toMatchObject({ entries: 202, corrected: 3 });
    expect(await rows()).toHaveLength(202);
  });

  it("keeps an entry that moved to a page which the list had already read", async () => {
    const { held, clockify, reconcile, rows } = await workspace();
    for (let index = 0; index < 205; index++) held.set(idOf(index), entry(idOf(index)));
    clockAt(NOW);
    await reconcile();
    const list = clockify.timeEntries.listForUser;
    clockify.timeEntries.listForUser = async (request) => {
      const page = await list(request);
      // An entry of page 1 is deleted after page 1 was read, so the first entry of page 2 is on no page.
      if (request.page === 1) held.delete(idOf(5));
      return page;
    };
    const read = clockify.timeEntries.get;
    const reads: string[] = [];
    clockify.timeEntries.get = (request) => {
      reads.push(request.timeEntryId);
      return read(request);
    };
    clockAt(NOW + 60_000);
    expect(await reconcile()).toMatchObject({ corrected: 0 });
    expect(await rows()).toHaveLength(205);
    // The next list lacks the deleted entry. Only an entry that a list lacks costs a read.
    clockAt(NOW + 120_000);
    expect(await reconcile()).toMatchObject({ corrected: 1 });
    expect((await rows()).map(({ id }) => id).sort()).toEqual([...held.keys()].sort());
    expect(reads).toEqual([idOf(200), idOf(5)]);
  });

  it("reads at most 1,000 missing entries in one run, and the next run reads the rest", async () => {
    const { db, clockify, reconcile, rows } = await workspace();
    await db.atomic(unlisted(1_003, USER));
    const read = clockify.timeEntries.get;
    let reads = 0;
    clockify.timeEntries.get = (request) => {
      reads++;
      return read(request);
    };
    clockAt(NOW);
    await expect(reconcile()).rejects.toThrow("and 3 are left. The next run reads them.");
    expect(reads).toBe(1_000);
    expect(await rows()).toHaveLength(3);
    clockAt(NOW + 60_000);
    expect(await reconcile()).toMatchObject({ corrected: 3 });
    expect(await rows()).toEqual([]);
  });

  it("removes no entry whose read fails, and ends as failed", async () => {
    const { held, clockify, reconcile, rows } = await workspace();
    for (const index of [1, 2]) held.set(idOf(index), entry(idOf(index)));
    clockAt(NOW);
    await reconcile();
    held.clear();
    const read = clockify.timeEntries.get;
    clockify.timeEntries.get = (request) => {
      if (request.timeEntryId === idOf(2))
        throw new ClockifyApiError({ statusCode: 403, message: "Access Denied" });
      return read(request);
    };
    clockAt(NOW + 60_000);
    await expect(reconcile()).rejects.toMatchObject({
      message: expect.stringContaining(`could not read entry ${idOf(2)}. The next run`),
      cause: { statusCode: 403 },
    });
    expect(await rows()).toMatchObject([{ id: idOf(2) }]);
  });

  it.each([
    [USER, OTHER_USER],
    [OTHER_USER, USER],
  ])("moves an entry from user %s to user %s without its delivery", async (from, to) => {
    const { held, reconcile, rows } = await workspace();
    held.set(ENTRY, entry(ENTRY, { userId: from }));
    clockAt(NOW);
    await reconcile();
    held.set(ENTRY, entry(ENTRY, { userId: to }));
    clockAt(NOW + 60_000);
    expect(await reconcile()).toMatchObject({ entries: 1, corrected: 1 });
    expect(await rows()).toMatchObject([{ id: ENTRY, userId: to }]);
  });

  describe("for many people", () => {
    const people = Array.from({ length: 20 }, (_, index) => idOf(0x100 + index));
    const down = () => new InternalServerError({ statusCode: 503, message: "Clockify is down." });
    const refused = () => new ClockifyApiError({ statusCode: 403, message: "Access Denied" });
    /** Twenty people with one entry each. `failures` says what the list of a person throws. */
    async function crowd() {
      const it = await workspace();
      it.users.splice(0, 2, ...people.toReversed());
      for (const [index, userId] of people.entries())
        it.held.set(idOf(index), entry(idOf(index), { userId }));
      const failures = new Map<string, () => Error>();
      const list = it.clockify.timeEntries.listForUser;
      const read: string[] = [];
      it.clockify.timeEntries.listForUser = async (request) => {
        read.push(request.userId);
        const failure = failures.get(request.userId);
        if (failure) throw failure();
        return list(request);
      };
      clockAt(NOW);
      return {
        ...it,
        failures,
        /** One reconcile, and the people whose lists it read. */
        async run() {
          read.length = 0;
          const result = await it.reconcile().catch((error: Error) => error.message.split("\n")[0]);
          const lists = [...read];
          // The lists that a stopped run had asked for ahead arrive before the next run.
          await new Promise((resolve) => setTimeout(resolve, 5));
          return { result, read: lists };
        },
        stored: async () => (await it.rows()).map(({ userId }) => userId).sort(),
      };
    }

    it("stores each step of a run that ends early, and the next run goes on after the last one", async () => {
      const { failures, run, stored } = await crowd();
      failures.set(people[9]!, () => new JobFenceError("shutting-down"));
      expect((await run()).result).toBe("shutting-down");
      expect(await stored()).toEqual(people.slice(0, 8));
      failures.clear();
      clockAt(NOW + 3_600_000);
      expect(await run()).toEqual({
        result: { users: 20, entries: 20, corrected: 20 },
        read: people.slice(8),
      });
      expect(await stored()).toEqual(people);
      clockAt(NOW + 7_200_000);
      expect(await run()).toEqual({
        result: { users: 20, entries: 20, corrected: 0 },
        read: people,
      });
    });

    it("begins again when the run that ended early was more than a day ago", async () => {
      const { failures, held, run, stored } = await crowd();
      failures.set(people[9]!, () => new JobFenceError("shutting-down"));
      await run();
      failures.clear();
      held.delete(idOf(0));
      clockAt(NOW + 90_000_000);
      expect(await run()).toEqual({
        result: { users: 20, entries: 19, corrected: 13 },
        read: people,
      });
      expect(await stored()).toEqual(people.slice(1));
    });

    it.each([
      ["Clockify refuses", refused],
      ["are too many for one list", () => new Error("The list has more than 200000 rows.")],
    ])(
      "goes on past a person whose entries %s, keeps their rows, and ends as failed",
      async (_, failure) => {
        const { failures, held, run, stored } = await crowd();
        await run();
        held.delete(idOf(3));
        held.delete(idOf(12));
        failures.set(people[3]!, failure);
        for (const expected of [0, 1]) {
          clockAt(NOW + (expected + 1) * 3_600_000);
          expect(await run()).toEqual({
            result: expect.stringContaining(`the entries of user ${people[3]}. The next run`),
            read: people,
          });
          expect(await stored()).toEqual(people.filter((_, index) => index !== 12));
        }
        failures.clear();
        clockAt(NOW + 10_800_000);
        expect((await run()).result).toEqual({ users: 20, entries: 18, corrected: 1 });
      },
    );

    it("ends when Clockify does not answer, goes on there, and passes over the same people the second time", async () => {
      const { failures, run, stored } = await crowd();
      for (const userId of people.slice(8)) failures.set(userId, down);
      expect((await run()).result).toBe("Clockify is down.");
      expect(await stored()).toEqual(people.slice(0, 8));
      // Eight people whom Clockify never answers about do not hold up the four behind them.
      for (const userId of people.slice(16)) failures.delete(userId);
      clockAt(NOW + 3_600_000);
      expect(await run()).toEqual({
        result: expect.stringContaining(
          `the entries of user ${people[8]} and 7 more. The next run`,
        ),
        read: people.slice(8),
      });
      expect(await stored()).toEqual([...people.slice(0, 8), ...people.slice(16)]);
      // That pass is over, so the next one reads everybody.
      failures.clear();
      clockAt(NOW + 7_200_000);
      expect(await run()).toEqual({
        result: { users: 20, entries: 20, corrected: 8 },
        read: people,
      });
    });

    it("ends as failed when only an earlier run of the pass met a refusal", async () => {
      const { failures, run } = await crowd();
      failures.set(people[3]!, refused);
      failures.set(people[9]!, () => new JobFenceError("shutting-down"));
      await run();
      failures.clear();
      clockAt(NOW + 3_600_000);
      expect((await run()).result).toMatch(/an earlier run could not read all entries/);
      clockAt(NOW + 7_200_000);
      expect((await run()).result).toEqual({ users: 20, entries: 20, corrected: 1 });
    });

    it("ends as failed when an earlier run of the pass left missing entries for the next one", async () => {
      const { db, failures, run, rows } = await crowd();
      await db.atomic(unlisted(1_003, people[0]!));
      failures.set(people[9]!, () => new JobFenceError("shutting-down"));
      expect((await run()).result).toBe("shutting-down");
      failures.clear();
      clockAt(NOW + 3_600_000);
      expect((await run()).result).toMatch(/and 3 are left. The next run reads them\.$/);
      expect(await rows()).toHaveLength(23);
      clockAt(NOW + 7_200_000);
      expect((await run()).result).toEqual({ users: 20, entries: 20, corrected: 3 });
      expect(await rows()).toHaveLength(20);
    });
  });

  it("does not bring back an entry that was deleted after the list was read", async () => {
    const { held, clockify, deliver, reconcile, rows } = await workspace();
    held.set(ENTRY, entry(ENTRY));
    const list = clockify.timeEntries.listForUser;
    clockify.timeEntries.listForUser = async (request) => {
      const page = await list(request);
      // The entry is deleted, and its delivery applied, between the list answer and the reconcile's write.
      if (held.delete(ENTRY)) {
        clockAt(NOW + 1_000);
        await deliver("TIME_ENTRY_DELETED");
      }
      return page;
    };
    clockAt(NOW);
    await reconcile();
    expect(await rows()).toEqual([]);
  });

  it("does not write over a delivery that changed the row after the reconcile read the table", async () => {
    const { held, racing, deliver, reconcile, rows } = await workspace();
    held.set(ENTRY, entry(ENTRY, { billable: true }));
    clockAt(NOW);
    await deliver("NEW_TIME_ENTRY");
    // The reconcile lists this state. A delivery stores a newer one before the reconcile writes.
    held.set(ENTRY, entry(ENTRY, { billable: false }));
    racing.write = async () => {
      held.set(ENTRY, entry(ENTRY, { billable: true, projectId: null }));
      clockAt(NOW + 61_000);
      await deliver("TIME_ENTRY_UPDATED");
    };
    clockAt(NOW + 60_000);
    expect(await reconcile()).toMatchObject({ corrected: 0 });
    expect(await rows()).toMatchObject([{ id: ENTRY, billable: true, projectId: null }]);
  });

  it("gives a migrated row without a user its user, keeps it until then, and drops a deleted entry", async () => {
    const { db, held, ctx, rows } = await workspace();
    held.set(idOf(1), entry(idOf(1)));
    held.set(idOf(2), entry(idOf(2), { userId: OTHER_USER }));
    // The user of this entry left the workspace, so no list has it. Clockify still answers its read by ID.
    held.set(idOf(4), entry(idOf(4), { userId: LEFT_USER }));
    for (const id of [idOf(1), idOf(2), idOf(3), idOf(4)])
      await db.run(
        sql(
          "INSERT INTO entries (workspace_id, id, user_id, started_at, ended_at, project_id, billable, observed_at, gone) VALUES ('workspace-a', ?, '', 0, 1000, NULL, 0, 0, 0)",
          [id],
        ),
      );
    clockAt(NOW);
    const during: string[][] = [];
    const progress = async () => void during.push((await rows()).map(({ id }) => id).sort());
    expect(await reconcileProjection(entries, { ...ctx, progress } as never)).toEqual({
      users: 2,
      entries: 2,
      corrected: 4,
    });
    expect(during[0]).toEqual([idOf(1), idOf(2), idOf(3), idOf(4)]);
    expect(await rows()).toMatchObject([
      { id: idOf(1), userId: USER, billable: true },
      { id: idOf(2), userId: OTHER_USER, billable: true },
      { id: idOf(4), userId: LEFT_USER, billable: true },
    ]);
    clockAt(NOW + 60_000);
    await reconcileProjection(entries, ctx as never);
    expect(await rows()).toHaveLength(3);
  });

  it("drops a tombstone at the next reconcile after the delete", async () => {
    const { db, held, deliver, reconcile } = await workspace();
    held.set(ENTRY, entry(ENTRY));
    clockAt(NOW);
    await deliver("NEW_TIME_ENTRY");
    held.delete(ENTRY);
    clockAt(NOW + 1_000);
    await deliver("TIME_ENTRY_DELETED");
    expect(await db.run(sql("SELECT gone FROM entries"))).toEqual([{ gone: 1 }]);
    clockAt(NOW + 60_000);
    await reconcile();
    expect(await db.run(sql("SELECT gone FROM entries"))).toEqual([]);
  });

  it("keeps the last days of a projection with a window, and lists only from its start", async () => {
    const recent = defineProjection({
      name: "recent",
      source: "timeEntries",
      running: true,
      since: { days: 7 },
    });
    const { held, clockify, deliver, reconcile, rows } = await workspace(recent as never);
    const starts: (string | undefined)[] = [];
    const list = clockify.timeEntries.listForUser;
    clockify.timeEntries.listForUser = async (request) => {
      starts.push((request as { start?: string }).start);
      return list(request);
    };
    const at = (day: string) => ({
      timeInterval: { start: `${day}T09:00:00Z`, end: `${day}T10:00:00Z` },
    });
    held.set(idOf(1), entry(idOf(1), at("2026-03-09")));
    held.set(idOf(2), entry(idOf(2), at("2026-03-01")));
    clockAt(NOW);
    await deliver("NEW_TIME_ENTRY", idOf(1));
    await deliver("NEW_TIME_ENTRY", idOf(2));
    expect(await rows()).toMatchObject([{ id: idOf(1) }]);
    await reconcile();
    expect(await rows()).toMatchObject([{ id: idOf(1) }]);
    // The bound is 14 hours before the window's start, because Clockify reads it in the installing user's zone.
    expect(starts).toEqual(["2026-03-02T22:00:00.000Z", "2026-03-02T22:00:00.000Z"]);
    // Eight days later the first entry is older than the window.
    clockAt(NOW + 8 * 86_400_000);
    await reconcile();
    expect(await rows()).toEqual([]);
  });
});

describe("a projection with a window", () => {
  it("keeps the tombstone of a delete that came while the reconcile ran", async () => {
    const recent = defineProjection({
      name: "recent",
      source: "timeEntries",
      running: true,
      since: { days: 7 },
    });
    const { db, clockify, deliver, reconcile } = await workspace(recent as never);
    const list = clockify.timeEntries.listForUser;
    let delivered = false;
    clockify.timeEntries.listForUser = async (request) => {
      if (!delivered) {
        delivered = true;
        clockAt(NOW + 1_000);
        // The table never held this entry, so its tombstone has no start.
        await deliver("TIME_ENTRY_DELETED");
        clockAt(NOW);
      }
      return list(request);
    };
    clockAt(NOW);
    await reconcile();
    expect(await db.run(sql("SELECT id, gone FROM recent"))).toEqual([{ id: ENTRY, gone: 1 }]);
  });
});

describe("a projection keeps workspaces apart", () => {
  it("stores, reads and reconciles each workspace's rows alone", async () => {
    const { db, held, at, delivery, deliver, reconcile, rows } = await workspace();
    const other = at("workspace-b");
    held.set(ENTRY, entry(ENTRY, { billable: true }));
    clockAt(NOW);
    await deliver("NEW_TIME_ENTRY");
    // The other workspace holds an entry with the same ID and another value.
    held.set(ENTRY, entry(ENTRY, { billable: false }));
    await applyDelivery(entries, delivery(other, "NEW_TIME_ENTRY"));
    expect(await rows()).toMatchObject([{ id: ENTRY, billable: true }]);
    expect(await entries.rows(other)).toMatchObject([{ id: ENTRY, billable: false }]);
    // The other workspace also holds the tombstone of a deleted entry.
    await applyDelivery(entries, delivery(other, "TIME_ENTRY_DELETED", idOf(9)));
    // The first workspace loses the entry. Its reconcile must not touch the other workspace's rows.
    held.delete(ENTRY);
    clockAt(NOW + 60_000);
    await reconcile();
    expect(await rows()).toEqual([]);
    expect(await entries.rows(other)).toMatchObject([{ id: ENTRY, billable: false }]);
    // The first workspace keeps its new tombstone until its next reconcile.
    expect(
      await db.run(sql("SELECT workspace_id, id, gone FROM entries ORDER BY workspace_id, id")),
    ).toEqual([
      { workspace_id: "workspace-a", id: ENTRY, gone: 1 },
      { workspace_id: "workspace-b", id: ENTRY, gone: 0 },
      { workspace_id: "workspace-b", id: idOf(9), gone: 1 },
    ]);
  });
});

describe("reading a projection on SQLite", () => {
  projectionRowTests(async () => {
    const db = createSqliteDatabase(":memory:");
    onTestFinished(() => db.close());
    return db;
  });
});

describe("reading a projection on D1", () => {
  projectionRowTests(async () => countedD1().db);
});

describe("reading a projection", () => {
  it("filters by start, user and declared field, in start order", async () => {
    const { held, reconcile, at, ctx } = await workspace();
    const on = (day: string) => ({
      timeInterval: { start: `${day}T09:00:00Z`, end: `${day}T10:00:00Z` },
    });
    held.set(idOf(1), entry(idOf(1), on("2026-03-03")));
    held.set(idOf(2), entry(idOf(2), { ...on("2026-03-01"), projectId: null }));
    held.set(idOf(3), entry(idOf(3), { ...on("2026-03-02"), userId: OTHER_USER, billable: false }));
    clockAt(NOW);
    await reconcile();
    const ids = async (filter: Parameters<typeof entries.rows>[1]) =>
      (await entries.rows(ctx, filter)).map((item) => item.id);
    expect(await ids({})).toEqual([idOf(2), idOf(3), idOf(1)]);
    expect(await ids({ startedFrom: Date.parse("2026-03-02T09:00:00Z") })).toEqual([
      idOf(3),
      idOf(1),
    ]);
    expect(await ids({ startedBefore: Date.parse("2026-03-02T09:00:00Z") })).toEqual([idOf(2)]);
    expect(await ids({ where: { userId: OTHER_USER } })).toEqual([idOf(3)]);
    expect(await ids({ where: { billable: true } })).toEqual([idOf(2), idOf(1)]);
    expect(await ids({ where: { projectId: null } })).toEqual([idOf(2)]);
    expect(await ids({ where: { projectId: [PROJECT, null] } })).toEqual([
      idOf(2),
      idOf(3),
      idOf(1),
    ]);
    expect(await ids({ where: { projectId: [] } })).toEqual([]);
    expect(await ids({ where: { projectId: undefined, userId: OTHER_USER } })).toEqual([idOf(3)]);
    expect(await ids({ where: { projectId: undefined } })).toEqual(await ids({}));
    expect(await entries.rows(at("workspace-b"))).toEqual([]);
  });

  it("types a row by the declared fields", () => {
    type Row = Awaited<ReturnType<typeof entries.rows>>[number];
    expectTypeOf<Row["endedAt"]>().toEqualTypeOf<number | null>();
    expectTypeOf<Row["projectId"]>().toEqualTypeOf<string | null>();
    expectTypeOf<Row["billable"]>().toEqualTypeOf<boolean>();
    expectTypeOf<Row>().not.toHaveProperty("description");
    type Where = NonNullable<NonNullable<Parameters<typeof entries.rows>[1]>["where"]>;
    expectTypeOf<keyof Where>().toEqualTypeOf<"userId" | "projectId" | "billable">();
  });
});

describe("declaring a projection", () => {
  const base = { key: "projected", name: "Projected", baseUrl: "https://projected.example" };

  it("adds a subscription for each event that a copy of the entries needs, and one hourly job", async () => {
    const addon = defineAddon({ ...base, store: "sqlite", projections: [entries] });
    const plan = await addon.compile();
    expect(plan.manifest.webhooks).toEqual([
      { event: "NEW_TIME_ENTRY", path: "/projections/entries/new-time-entry" },
      { event: "NEW_TIMER_STARTED", path: "/projections/entries/new-timer-started" },
      { event: "TIMER_STOPPED", path: "/projections/entries/timer-stopped" },
      { event: "TIME_ENTRY_UPDATED", path: "/projections/entries/time-entry-updated" },
      { event: "TIME_ENTRY_DELETED", path: "/projections/entries/time-entry-deleted" },
    ]);
    expect(plan.machines.map(({ name, spec }) => [name, spec.every])).toEqual([
      [entries.job, "hour"],
    ]);
    expect(entries.job).toBe("projection.entries");
    // Each call of with() adds to the handlers of the one before.
    const both = entries.with({ changed: { handler() {} } }).with({ reconciled: { handler() {} } });
    expect([typeof both.changed?.handler, typeof both.reconciled?.handler]).toEqual([
      "function",
      "function",
    ]);
    expect(plan.manifest.scopes).toEqual(expect.arrayContaining(["TIME_ENTRY_READ", "USER_READ"]));
  });

  it("refuses a name that is not a table name, an unknown field and a bad window", () => {
    const declare = (change: object) => () =>
      defineProjection({
        name: "entries",
        source: "timeEntries",
        running: true,
        ...change,
      } as never);
    expect(declare({ name: "Time Entries" })).toThrow(AddonDefinitionError);
    expect(declare({ name: "clockify_entries" })).toThrow(AddonDefinitionError);
    // SQLite refuses "index" as a table name, and only PostgreSQL refuses "user".
    for (const name of ["order", "group", "index", "user"])
      expect(declare({ name })).toThrow(`cannot have the name ${name}`);
    expect(declare({ fields: ["tagIds"] })).toThrow(/cannot keep tagIds/);
    expect(declare({ since: { days: 0 } })).toThrow(/whole number of days/);
    expect(declare({ source: "projects" })).toThrow(/timeEntries/);
  });

  it("refuses an add-on webhook on an event the projection receives", () => {
    expect(() =>
      defineAddon({
        ...base,
        store: "sqlite",
        projections: [entries],
        webhooks: [webhook({ events: "TIME_ENTRY_UPDATED", handler: () => {} })],
      }),
    ).toThrow(/Projection entries receives TIME_ENTRY_UPDATED/);
  });
});

describe("an add-on with a projection, against the Clockify twin", { timeout: 60_000 }, () => {
  const base = { key: "projected", name: "Projected", baseUrl: "https://projected.example" };

  it("keeps the table through its webhooks and its hourly job, and runs the add-on's handlers", async () => {
    const changes: unknown[] = [];
    const reconciled: unknown[] = [];
    const kept = entries.with({
      changed: {
        uses: ["workspaces.get"],
        async handler(ctx, change) {
          // The handler's own operation is allowed, and the table already holds the change.
          await ctx.clockify.workspaces.get();
          changes.push({
            event: ctx.event,
            before: change.before?.billable,
            after: change.after?.billable,
            stored: (await entries.rows(ctx, { where: { userId: ctx.payload.userId } })).length,
          });
        },
      },
      reconciled: {
        handler(ctx, result) {
          reconciled.push({ ...result, workspaceId: ctx.workspaceId });
        },
      },
    });
    const addon = defineAddon({ ...base, store: "sqlite", projections: [kept] });
    const db = createSqliteDatabase(":memory:");
    onTestFinished(() => db.close());
    const { manifest } = await addon.compile();
    const errors: unknown[] = [];
    const twin = emulateAddon({
      manifest,
      role: "owner",
      handler: (request) => app.fetchHandler(request),
    });
    onTestFinished(() => twin.close());
    const app = await addon.instantiate({
      parentOrigin: "https://app.clockify.me",
      publicKey: twin.publicKeyPem,
      fetch: twin.fetch,
      db,
      onError: (error) => errors.push(error),
    });
    onTestFinished(() => app.shutdown());
    expect((await twin.sendLifecycle("INSTALLED")).ok).toBe(true);
    const ctx = { db, workspaceId: twin.workspaceId };
    const user = twin.asUser(twin.userId, { settings: twin.settings, scope: twin.scope });
    const send = async (method: string, path: string, body?: unknown) => {
      const response = await user.fetch(
        new Request(`${twin.url}/workspaces/${twin.workspaceId}${path}`, {
          method,
          headers: { "x-api-key": "local", "content-type": "application/json" },
          ...(body !== undefined && { body: JSON.stringify(body) }),
        }),
      );
      expect(response.ok, `${method} ${path} answered ${response.status}`).toBe(true);
      await twin.advance(1_000);
      return response;
    };

    const created = (await (
      await send("POST", "/time-entries", {
        start: "2026-03-02T09:00:00Z",
        end: "2026-03-02T10:00:00Z",
        billable: true,
        description: "Work",
      })
    ).json()) as { id: string };
    expect(await entries.rows(ctx)).toMatchObject([
      {
        id: created.id,
        userId: twin.userId,
        startedAt: Date.parse("2026-03-02T09:00:00Z"),
        endedAt: Date.parse("2026-03-02T10:00:00Z"),
        billable: true,
      },
    ]);
    const cut = "2026-03-02T09:30:00Z";
    const { record } = await twin.act("timeEntries.split", { timeEntryId: created.id, at: cut });
    const second = {
      id: (record as { id: string }[])[1]!.id,
      startedAt: Date.parse(cut),
      endedAt: Date.parse("2026-03-02T10:00:00Z"),
    };
    await twin.advance(1_000);
    expect(await entries.rows(ctx)).toMatchObject([
      { id: created.id, endedAt: Date.parse(cut) },
      second,
    ]);
    await send("DELETE", `/time-entries/${created.id}`);
    expect(await entries.rows(ctx)).toMatchObject([second]);
    expect(changes).toEqual([
      { event: "NEW_TIME_ENTRY", before: undefined, after: true, stored: 1 },
      { event: "TIME_ENTRY_UPDATED", before: true, after: true, stored: 1 },
      { event: "NEW_TIME_ENTRY", before: undefined, after: true, stored: 2 },
      { event: "TIME_ENTRY_DELETED", before: true, after: undefined, stored: 1 },
    ]);

    // An entry that no delivery reported: the hourly job adds it.
    (twin.state.entries as unknown[]).push({
      id: "0000000000000000000000ee",
      workspaceId: twin.workspaceId,
      userId: twin.userId,
      description: "Missed",
      billable: false,
      projectId: null,
      timeInterval: { start: "2026-03-03T09:00:00Z", end: "2026-03-03T09:30:00Z" },
    });
    const outcomes = await app.runSchedules({ now: Date.now() + 3_600_000 });
    expect(outcomes.map(({ job, status }) => [job, status])).toEqual([[entries.job, "started"]]);
    for (const outcome of outcomes)
      if (outcome.status === "started")
        expect(await outcome.completion).toMatchObject({ status: "succeeded" });
    // The table now holds each entry of the twin: the missed one and the ones the twin started with.
    const held = twin.state.entries as { id: string }[];
    const rows = await entries.rows(ctx);
    expect(rows.map((row) => row.id).sort()).toEqual(held.map((item) => item.id).sort());
    expect(rows).toContainEqual({
      id: "0000000000000000000000ee",
      userId: twin.userId,
      startedAt: Date.parse("2026-03-03T09:00:00Z"),
      endedAt: Date.parse("2026-03-03T09:30:00Z"),
      projectId: null,
      billable: false,
    });
    const users = (twin.state.users as unknown[]).length;
    // The table already had the second part of the split entry.
    expect(reconciled).toEqual([
      { users, entries: held.length, corrected: held.length - 1, workspaceId: twin.workspaceId },
    ]);
    expect(errors).toEqual([]);

    // Uninstall deletes the rows with the rest of the workspace's data.
    expect((await twin.sendLifecycle("DELETED")).ok).toBe(true);
    expect(await db.run(sql("SELECT id FROM entries"))).toEqual([]);
  });
});
