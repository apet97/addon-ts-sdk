import { describe, expect, it, onTestFinished, vi } from "vitest";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import pg from "pg";
import {
  defineAddon,
  json,
  jsonLogger,
  type AddonEvent,
  type CompiledAddon,
  type InstallMigration,
  type RuntimeEnv,
} from "../src/define";
import { createRequestBudget } from "../src/define/budget";
import { RequestTime, type Waiting } from "../src/define/request-time";
import {
  REQUEST_BUDGET_TABLE_SQL,
  sharedRequestBudget,
  sqlRequestBudget,
  type SharedRequestBudget,
} from "../src/define/shared-budget";
import { createMetrics } from "../src/define/observe";
import { JobFenceError } from "../src/jobs";
import { createPostgresDatabase } from "../src/stores/postgres";
import { createSqliteDatabase } from "../src/stores/sqlite";
import { defineInstallationTable, sql, type SqlDatabase } from "../src/stores/sql";

const parentOrigin = "https://app.clockify.me";
const base = { key: "notes-kit", name: "Notes kit", baseUrl: "https://notes.example" };
const workspaces = ["0000000000000000000000a1", "0000000000000000000000b2"] as const;
const entry = (workspaceId: string, id: string) => ({
  workspaceId,
  id,
  userId: "userA",
  description: "Kit",
  billable: true,
  tagIds: [],
  projectId: null,
  taskId: null,
  timeInterval: { start: "2026-01-01T00:00:00Z", end: null, duration: null },
});

function sqlite() {
  const db = createSqliteDatabase(":memory:");
  onTestFinished(() => db.close());
  return db;
}

async function postgres() {
  return (await postgresPools(1))?.[0];
}

/** Databases on separate pools over one fresh schema, like processes sharing one database. */
async function postgresPools(count: number) {
  const url = process.env.CLOCKIFY_TEST_POSTGRES_URL;
  if (!url) return undefined;
  const schema = "kit_" + crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pools = Array.from(
    { length: count },
    () => new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` }),
  );
  onTestFinished(async () => {
    await Promise.all(pools.map((pool) => pool.end()));
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  });
  return pools.map((pool) => createPostgresDatabase(pool));
}

const failing = { count: 0 };

const firstMigration: InstallMigration[] = [
  {
    version: 1,
    async run(ctx) {
      await ctx.storage.put("meta", "schema", { version: 1, from: ctx.fromVersion });
    },
  },
];

function notesAddon(installMigrations = firstMigration): CompiledAddon {
  return defineAddon({
    ...base,
    migrations: [
      {
        version: 1,
        statements: [
          defineInstallationTable({
            name: "app_notes",
            columnsSql: "note TEXT NOT NULL",
            primaryKeySql: "workspace_id, addon_id, note",
          }),
        ],
      },
    ],
    installMigrations,
    actions: (action) => ({
      write: action({
        async handler(ctx) {
          const body = ctx.request.body as { value: string };
          const written = await ctx.storage.put("notes", "k", { value: body.value });
          if (ctx.db)
            await ctx.db.run(
              sql("INSERT INTO app_notes VALUES (?, ?, ?) ON CONFLICT DO NOTHING", [
                ctx.workspaceId,
                ctx.addonId,
                body.value,
              ]),
            );
          return json(written);
        },
      }),
      listing: action({
        async handler(ctx) {
          return json(await ctx.storage.list("notes"));
        },
      }),
      read: action({
        async handler(ctx) {
          return json({
            note: (await ctx.storage.get("notes", "k"))?.value ?? null,
            meta: (await ctx.storage.get("meta", "schema"))?.value ?? null,
          });
        },
      }),
      burst: action({
        uses: ["tags.list"],
        async handler(ctx) {
          await Promise.all(Array.from({ length: 20 }, () => ctx.clockify.tags.list()));
          return json({ ok: true });
        },
      }),
      progress: action({
        async handler(ctx) {
          return json({
            crawl: (await ctx.jobs.progress("crawl")) ?? null,
            missing: (await ctx.jobs.progress("missing")) ?? null,
          });
        },
      }),
      crawl: action({
        async handler(ctx) {
          const started = await ctx.jobs.start("crawl", { subjectId: "crawl" });
          if (started.status !== "started") return json(started);
          return json((await started.completion).status);
        },
      }),
    }),
    jobs: (job) => ({
      crawl: job({
        uses: ["tags.list"],
        async run(ctx) {
          const total = 30;
          const refused = await ctx
            .progress({ done: 2, total: 1 })
            .catch((error: unknown) => error);
          if (!(refused instanceof TypeError))
            throw new Error("Progress above total was accepted.");
          for (let done = 0; done < total; done += 3) {
            await Promise.all([0, 1, 2].map(() => ctx.clockify.tags.list()));
            await ctx.progress({ done: done + 3, total, message: "Reading tags" });
          }
          return { total };
        },
      }),
    }),
    webhooks: (webhook) => [
      webhook({
        events: "NEW_TIME_ENTRY",
        mode: "once",
        key: (payload) => payload.id,
        async handler(ctx) {
          if (failing.count > 0) {
            failing.count--;
            throw new Error("Downstream unavailable");
          }
          await ctx.storage.put("entries", ctx.payload.id, { seen: true });
        },
      }),
    ],
  });
}

async function host(
  addon: CompiledAddon,
  workspaceId: string,
  options: RuntimeEnv = {},
  emulatorOptions: Record<string, unknown> = {},
) {
  const { manifest } = await addon.compile();
  const sent: number[] = [];
  const late: { app?: Awaited<ReturnType<CompiledAddon["instantiate"]>> } = {};
  const emulator = emulateAddon({
    manifest,
    workspaceId,
    rateLimit: false,
    handler: (request) => late.app!.fetchHandler(request),
    ...emulatorOptions,
  });
  const app = (late.app = await addon.instantiate({
    parentOrigin,
    publicKey: emulator.publicKeyPem,
    fetch: (input, init) => {
      sent.push(performance.now());
      return emulator.fetch(input, init);
    },
    ...options,
  }));
  onTestFinished(async () => {
    await app.shutdown();
    await emulator.close();
  });
  const ids = { workspaceId: emulator.workspaceId, addonId: emulator.addonId };
  const call = async (name: string, body: unknown = {}) => {
    const response = await emulator.sendFromComponent("/actions/" + name, {
      method: "POST",
      body,
    });
    return { status: response.status, body: await response.json() };
  };
  return { app, emulator, ids, call, sent };
}

/** A budget on a shared store that writes down its slots. It learns of its first slot `late` milliseconds late. */
function sharedBudget(perSecond: number, store: SharedRequestBudget, slots: number[], late = 0) {
  let first = late > 0;
  return createRequestBudget(
    { perSecond },
    {
      shared: {
        async take(...request) {
          const slot = await store.take(...request);
          slots.push(slot!.at);
          if (first) await new Promise((done) => setTimeout(done, late));
          first = false;
          return slot;
        },
      },
    },
  );
}

/**
 * The budget keeps 1001 ms between its own send times. The clock of a test reads each one a moment later, and a busy
 * machine makes that moment longer for one request than for another, so these tests count in a slightly shorter window.
 */
const SEEN_WINDOW_MS = 990;

function maxInWindow(times: readonly number[], windowMs = 1000) {
  const sorted = [...times].sort((a, b) => a - b);
  let max = 0;
  for (let i = 0, j = 0; i < sorted.length; i++) {
    while (sorted[i]! - sorted[j]! >= windowMs) j++;
    max = Math.max(max, i - j + 1);
  }
  return max;
}

describe("production kit", { timeout: 30_000 }, () => {
  for (const [name, open] of [
    ["sqlite", async () => sqlite()],
    ["postgres", postgres],
  ] as const) {
    it(`isolates storage per workspace and removes every row of an uninstalled one (${name})`, async (test) => {
      const db: SqlDatabase | undefined = await open();
      if (!db) return test.skip();
      const addon = notesAddon();
      const a = await host(addon, workspaces[0], { db });
      const b = await host(addon, workspaces[1], { db });
      expect((await a.emulator.sendLifecycle("INSTALLED")).status).toBe(204);
      expect((await b.emulator.sendLifecycle("INSTALLED")).status).toBe(204);
      expect(await a.call("read")).toEqual({
        status: 200,
        body: { note: null, meta: { version: 1, from: 0 } },
      });
      expect((await a.call("write", { value: "from A" })).body).toEqual({ ok: true, revision: 1 });
      expect((await b.call("read")).body.note).toBeNull();
      expect((await b.call("write", { value: "from B" })).body).toEqual({ ok: true, revision: 1 });
      expect((await a.call("write", { value: "again A" })).body.revision).toBe(2);
      expect((await a.call("read")).body.note).toEqual({ value: "again A" });
      expect((await b.call("read")).body.note).toEqual({ value: "from B" });
      expect((await a.call("listing")).body).toEqual({
        items: [{ key: "k", value: { value: "again A" }, revision: 2 }],
      });
      expect((await b.call("listing")).body).toEqual({
        items: [{ key: "k", value: { value: "from B" }, revision: 1 }],
      });
      // A job of one workspace is invisible to the other, even under the same subject ID.
      expect((await a.call("crawl")).body).toBe("succeeded");
      expect((await a.call("progress")).body.crawl).toMatchObject({ done: 30, total: 30 });
      expect((await b.call("progress")).body.crawl).toBeNull();
      expect(
        await a.emulator.sendWebhook("NEW_TIME_ENTRY", entry(a.ids.workspaceId, "e1")),
      ).toMatchObject({ status: 204 });
      expect(Object.keys(await a.app.residualData(a.ids))).toEqual(
        expect.arrayContaining([
          "clockify_installations",
          "clockify_addon_data",
          "app_notes",
          // PostgreSQL shares the request budget by default, so the kit's calls reserved slots.
          ...(name === "postgres" ? ["clockify_addon_request_budget"] : []),
        ]),
      );

      expect((await a.emulator.sendLifecycle("DELETED")).status).toBe(204);
      expect(await a.app.residualData(a.ids)).toEqual({});
      expect(await b.app.residualData(b.ids)).toMatchObject({
        // The note, the value that the migration wrote, and the kit's claim for the migration.
        clockify_addon_data: 3,
        app_notes: 1,
      });
      expect((await b.call("read")).body.note).toEqual({ value: "from B" });
      expect(a.app.metrics()).toMatchObject({ lifecycle: { "DELETED 204": 1 } });
    });
  }

  it("counts and reports a lifecycle call whose hook throws", async () => {
    const broken = () => {
      throw new Error("Broken hook");
    };
    const events: AddonEvent[] = [];
    const onError = vi.fn();
    const { emulator, app } = await host(
      defineAddon({
        ...base,
        store: "memory",
        onStatusChanged: broken,
        onDeleted: broken,
      }),
      workspaces[0],
      { observe: (event) => events.push(event), onError },
    );
    expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
    expect((await emulator.sendLifecycle("STATUS_CHANGED", { status: "ACTIVE" })).status).toBe(500);
    expect((await emulator.sendLifecycle("DELETED")).status).toBe(500);
    expect(app.metrics().lifecycle).toMatchObject({ "STATUS_CHANGED 500": 1, "DELETED 500": 1 });
    expect(events).toContainEqual({
      type: "lifecycle",
      workspaceId: workspaces[0],
      lifecycle: "STATUS_CHANGED",
      status: 500,
    });
    expect(onError.mock.calls.map(([error]) => (error as Error).message)).toEqual([
      "Broken hook",
      "Broken hook",
    ]);
  });

  it("keeps the memory store isolated, conditional and cleared at uninstall", async () => {
    const addon = defineAddon({
      ...base,
      actions: (action) => ({
        cas: action({
          async handler(ctx) {
            const first = await ctx.storage.put("c", "x", 1, { expectedRevision: 0 });
            const again = await ctx.storage.put("c", "x", 2, { expectedRevision: 0 });
            const update = await ctx.storage.put("c", "x", 3, { expectedRevision: 1 });
            await ctx.storage.put("c", "y", 4);
            await ctx.storage.put("c", "z", 5);
            const page = await ctx.storage.list("c", { limit: 2 });
            const rest = await ctx.storage.list("c", { after: page.next });
            const removed = await ctx.storage.delete("c", "y", { expectedRevision: 9 });
            return json({ first, again, update, page, rest, removed });
          },
        }),
      }),
    });
    const { emulator, app, ids, call } = await host(addon, workspaces[0]);
    await emulator.sendLifecycle("INSTALLED");
    expect((await call("cas")).body).toEqual({
      first: { ok: true, revision: 1 },
      again: { ok: false },
      update: { ok: true, revision: 2 },
      page: {
        items: [
          { key: "x", value: 3, revision: 2 },
          { key: "y", value: 4, revision: 1 },
        ],
        next: "y",
      },
      rest: { items: [{ key: "z", value: 5, revision: 1 }] },
      removed: false,
    });
    expect(await app.residualData(ids)).toEqual({ data: 3 });
    await emulator.sendLifecycle("DELETED");
    expect(await app.residualData(ids)).toEqual({});
  });

  for (const [name, open] of [
    ["memory", async () => undefined],
    ["sqlite", async () => sqlite()],
  ] as const) {
    it(`refuses a handler's write that outlives an uninstall and a reinstall (${name})`, async () => {
      const db = await open();
      const onError = vi.fn();
      const started = Promise.withResolvers<void>();
      const gate = Promise.withResolvers<void>();
      const addon = defineAddon({
        ...base,
        actions: (action) => ({
          slow: action({
            async handler(ctx) {
              started.resolve();
              await gate.promise;
              return json(await ctx.storage.put("notes", "k", { value: "stale" }));
            },
          }),
          read: action({
            async handler(ctx) {
              return json({ note: (await ctx.storage.get("notes", "k"))?.value ?? null });
            },
          }),
        }),
      });
      const app = await host(addon, workspaces[0], { db, onError });
      expect((await app.emulator.sendLifecycle("INSTALLED")).status).toBe(204);
      const slow = app.emulator.sendFromComponent("/actions/slow", { method: "POST", body: {} });
      await started.promise;
      expect((await app.emulator.sendLifecycle("DELETED")).status).toBe(204);
      expect((await app.emulator.sendLifecycle("INSTALLED")).status).toBe(204);
      gate.resolve();
      expect((await slow).status).toBe(401);
      expect(await app.call("read")).toEqual({ status: 200, body: { note: null } });
      expect(onError).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringMatching(/its write was refused/) }),
        expect.objectContaining({ source: "storage" }),
      );
    });
  }

  it("answers DELETED with 500 when the purge fails, and removes the rows once the purge can run", async () => {
    const db = sqlite();
    const onError = vi.fn();
    const addon = defineAddon({
      ...base,
      migrations: [
        {
          version: 1,
          statements: [
            "CREATE TABLE app_parents (workspace_id TEXT NOT NULL, id TEXT PRIMARY KEY)",
            // A child without a workspace column and without ON DELETE CASCADE blocks the purge.
            "CREATE TABLE app_children (id TEXT PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES app_parents(id))",
          ],
        },
      ],
      actions: (action) => ({
        seed: action({
          async handler(ctx) {
            await ctx.db!.run(sql("INSERT INTO app_parents VALUES (?, ?)", [ctx.workspaceId, "p"]));
            await ctx.db!.run(sql("INSERT INTO app_children VALUES (?, ?)", ["c", "p"]));
            return json({ ok: true });
          },
        }),
      }),
    });
    const first = await host(addon, workspaces[0], { db, onError });
    expect((await first.emulator.sendLifecycle("INSTALLED")).status).toBe(204);
    await first.call("seed");
    expect((await first.emulator.sendLifecycle("DELETED")).status).toBe(500);
    expect(onError).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ source: "storage" }),
    );
    expect(await first.app.residualData(first.ids)).toEqual({ app_parents: 1 });
    // A redelivery fails the same way while the blocking row remains.
    expect((await first.emulator.sendLifecycle("DELETED")).status).toBe(500);

    // Once nothing blocks it, a restart deletes the rows of the removed installation.
    await db.run(sql("DELETE FROM app_children"));
    await first.app.shutdown();
    const second = await host(addon, workspaces[0], { db, onError });
    expect(await second.app.residualData(second.ids)).toEqual({});

    // A reinstall never sees rows that a failed uninstall left.
    expect((await second.emulator.sendLifecycle("INSTALLED")).status).toBe(204);
    await second.call("seed");
    expect((await second.emulator.sendLifecycle("DELETED")).status).toBe(500);
    await db.run(sql("DELETE FROM app_children"));
    expect((await second.emulator.sendLifecycle("INSTALLED")).status).toBe(204);
    expect(await second.app.residualData(second.ids)).not.toHaveProperty("app_parents");
    expect((await second.emulator.sendLifecycle("DELETED")).status).toBe(204);
    expect(await second.app.residualData(second.ids)).toEqual({});
  });

  it("runs pending install migrations at startup for existing installations, once each", async () => {
    const db = sqlite();
    const first = await host(notesAddon(), workspaces[0], { db });
    await first.emulator.sendLifecycle("INSTALLED");
    await first.app.shutdown();
    const runs = vi.fn();
    const upgraded = notesAddon([
      { version: 1, run: () => runs(1) },
      {
        version: 2,
        async run(ctx) {
          runs(2);
          const old = await ctx.storage.get<{ version: number }>("meta", "schema");
          await ctx.storage.put("meta", "schema", { version: 2, previous: old!.value.version });
        },
      },
    ]);
    const instance = await upgraded.instantiate({
      parentOrigin,
      publicKey: first.emulator.publicKeyPem,
      fetch: first.emulator.fetch,
      db,
    });
    onTestFinished(() => instance.shutdown());
    expect(runs.mock.calls).toEqual([[2]]);
    expect(instance.metrics().migrations).toEqual({ applied: 1 });
    expect(await instance.migrateInstallations()).toEqual([]);
    expect(runs).toHaveBeenCalledTimes(1);
    const rows = await db.run(
      sql("SELECT value_json FROM clockify_addon_data WHERE collection = 'meta'"),
    );
    expect(rows.map((row) => JSON.parse(String(row.value_json)))).toEqual([
      { version: 2, previous: 1 },
    ]);
    await expect(
      defineAddon({
        ...base,
        installMigrations: [
          { version: 2, run() {} },
          { version: 1, run() {} },
        ],
      }).instantiate({ parentOrigin }),
    ).rejects.toThrow(/increasing order/);
  });

  it("finishes an INSTALLED that comes while the claim of a crashed process still holds its migrations", async () => {
    const db = sqlite();
    const runs = vi.fn();
    const { app, emulator, ids } = await host(
      notesAddon([
        {
          version: 1,
          async run(ctx) {
            runs();
            if (runs.mock.calls.length === 1) throw new Error("The process ends here");
            await ctx.storage.put("meta", "schema", { version: 1 });
          },
        },
      ]),
      workspaces[0],
      { db, onError: () => undefined },
    );
    expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(500);
    const load = () => app.stores.installations.load(ids.workspaceId, ids.addonId);
    const refused = (await load())!;
    // What a process that ended without another word leaves behind, here for less than its 30 seconds.
    const until = Date.now() + 1_500;
    await db.run(
      sql(
        "UPDATE clockify_addon_data SET value_json = ? WHERE collection = 'kit/migrations' AND item_key = 'claim'",
        [JSON.stringify({ until })],
      ),
    );
    const answer = emulator.sendLifecycle("INSTALLED");
    // The add-on has the record and its token before it waits, so nothing is lost when Clockify stops listening.
    await vi.waitFor(async () =>
      expect((await load())!.installedAt).toBeGreaterThan(refused.installedAt!),
    );
    expect(Date.now()).toBeLessThan(until);
    expect((await answer).status).toBe(204);
    expect(Date.now()).toBeGreaterThanOrEqual(until);
    expect(runs).toHaveBeenCalledTimes(2);
    expect(await app.migrateInstallations()).toEqual([]);
  });

  it.each([
    [
      "throws",
      () => {
        throw new Error("Observer broke");
      },
    ],
    ["rejects", () => Promise.reject(new Error("Observer broke"))],
  ])("reports a failing install migration and an observer that %s", async (_, observe) => {
    const db = sqlite();
    const first = await host(notesAddon(), workspaces[0], { db });
    await first.emulator.sendLifecycle("INSTALLED");
    await first.app.shutdown();
    const onError = vi.fn();
    const instance = await notesAddon([
      { version: 1, run: () => undefined },
      { version: 2, run: () => Promise.reject(new Error("Bad data")) },
    ]).instantiate({
      parentOrigin,
      publicKey: first.emulator.publicKeyPem,
      fetch: first.emulator.fetch,
      db,
      onError,
      observe,
    });
    onTestFinished(() => instance.shutdown());
    expect(onError.mock.calls.map(([error]) => (error as Error).message)).toEqual(
      expect.arrayContaining(["Bad data", "Observer broke"]),
    );
    expect(instance.metrics().migrations).toEqual({ failed: 1 });
    expect(await instance.migrateInstallations()).toEqual([
      expect.objectContaining({ workspaceId: workspaces[0] }),
    ]);
  });

  it("keeps combined job and request traffic of one workspace under the budget and records progress", async () => {
    const db = sqlite();
    const events: AddonEvent[] = [];
    const { emulator, app, ids, call, sent } = await host(notesAddon(), workspaces[0], {
      db,
      requestBudget: { perSecond: 20 },
      observe: (event) => events.push(event),
    });
    await emulator.sendLifecycle("INSTALLED");
    sent.length = 0;
    const [job, burst] = await Promise.all([call("crawl"), call("burst")]);
    expect([job.body, burst.body]).toEqual(["succeeded", { ok: true }]);
    expect(sent).toHaveLength(50);
    expect(maxInWindow(sent, SEEN_WINDOW_MS)).toBeLessThanOrEqual(20);
    expect((await call("progress")).body).toMatchObject({
      crawl: { done: 30, total: 30, message: "Reading tags" },
      missing: null,
    });
    const clockify = events.filter((event) => event.type === "clockify");
    expect(clockify).toHaveLength(50);
    expect(clockify.every((event) => event.workspaceId === ids.workspaceId)).toBe(true);
    expect(app.metrics().byWorkspace).toEqual({ [ids.workspaceId]: 50 });
  });

  it("pauses the workspace after a 429 and lets the job recover", async () => {
    const db = sqlite();
    const { emulator, app, call, sent } = await host(notesAddon(), workspaces[0], { db });
    await emulator.sendLifecycle("INSTALLED");
    sent.length = 0;
    emulator.inject({ kind: "clockify-429", retryAfter: 1, remaining: 1, operation: "tags.list" });
    expect((await call("crawl")).body).toBe("succeeded");
    expect(app.metrics().rateLimited).toBe(1);
    const statuses = emulator.requests
      .filter(({ action }) => action === "tags.list")
      .map(({ status }) => status);
    expect(statuses.filter((status) => status === 429)).toHaveLength(1);
    expect(statuses.filter((status) => status === 200)).toHaveLength(30);
    const after429 = sent.slice(3);
    expect(Math.min(...after429) - Math.min(...sent)).toBeGreaterThanOrEqual(900);
  });

  it("keeps a failed webhook for replay, replays it once and deduplicates a redelivery", async () => {
    const db = sqlite();
    const onError = vi.fn();
    const { emulator, app, ids } = await host(notesAddon(), workspaces[0], { db, onError });
    await emulator.sendLifecycle("INSTALLED");
    failing.count = 1;
    const payload = entry(ids.workspaceId, "e9");
    expect((await emulator.sendWebhook("NEW_TIME_ENTRY", payload)).status).toBe(500);
    const [failure] = await app.failedWebhooks(ids);
    expect(failure).toMatchObject({ event: "NEW_TIME_ENTRY", attempts: 1, error: "Error" });
    expect(JSON.stringify(failure)).not.toContain(emulator.authToken);
    await emulator.sendLifecycle("STATUS_CHANGED", { status: "INACTIVE" });
    expect(await app.replayWebhooks(ids)).toEqual([
      { id: failure!.id, event: "NEW_TIME_ENTRY", outcome: "skipped" },
    ]);
    await emulator.sendLifecycle("STATUS_CHANGED", { status: "ACTIVE" });
    failing.count = 1;
    expect(await app.replayWebhooks(ids)).toEqual([
      { id: failure!.id, event: "NEW_TIME_ENTRY", outcome: "failed" },
    ]);
    expect((await app.failedWebhooks(ids))[0]!.attempts).toBe(2);
    expect(await app.replayWebhooks(ids)).toEqual([
      { id: failure!.id, event: "NEW_TIME_ENTRY", outcome: "done", status: 204 },
    ]);
    expect(await app.failedWebhooks(ids)).toEqual([]);
    expect((await emulator.sendWebhook("NEW_TIME_ENTRY", payload)).status).toBe(204);
    expect(app.metrics().webhooks).toEqual({ failed: 2, replayed: 1, duplicate: 1 });
  });

  it("emits structured events without tokens", async () => {
    const lines: string[] = [];
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => errors.mockRestore());
    const { emulator, call } = await host(notesAddon(), workspaces[0], {
      db: sqlite(),
      observe: jsonLogger(
        (line) => lines.push(line),
        () => 0,
      ),
    });
    await emulator.sendLifecycle("INSTALLED");
    await call("burst");
    await emulator.sendComponent("/actions/read");
    const text = lines.join("\n") + JSON.stringify(errors.mock.calls);
    expect(lines.length).toBeGreaterThan(20);
    expect(JSON.parse(lines[0]!)).toMatchObject({ at: "1970-01-01T00:00:00.000Z" });
    expect(text).not.toContain(emulator.authToken);
    expect(text).not.toMatch(/eyJ[\w-]{10,}\./);
    expect(text).not.toContain("auth_token");
  });
});

describe("request budget", () => {
  it("spaces requests per workspace, leaves other workspaces alone and rejects limits above 50", async () => {
    const budget = createRequestBudget({ perSecond: 50 });
    const times: Record<string, number[]> = { a: [], b: [] };
    const send = (workspace: "a" | "b") =>
      budget.wrap(workspace, async () => {
        times[workspace]!.push(performance.now());
        return new Response(null, { status: 200 });
      })("https://api.clockify.me/api/v1/x?secret=1");
    await Promise.all([
      ...Array.from({ length: 60 }, () => send("a")),
      ...Array.from({ length: 5 }, () => send("b")),
    ]);
    expect(maxInWindow(times.a!, SEEN_WINDOW_MS)).toBeLessThanOrEqual(50);
    // They ask after 60 requests of the other workspace and leave before the ones that wait.
    expect(Math.max(...times.b!)).toBeLessThan(times.a![50]!);
    expect(() => createRequestBudget({ perSecond: 51 })).toThrow(/from 1 to 50/);
  });

  it("pauses only the workspace that got a 429", async () => {
    const budget = createRequestBudget({ perSecond: 50 });
    const limited = budget.wrap("a", async () => new Response(null, { status: 429 }));
    expect((await limited("https://api.clockify.me/api/v1/x")).status).toBe(429);
    const started = performance.now();
    const order: string[] = [];
    const send = async (workspace: string) => {
      const request = budget.wrap(workspace, async () => new Response(null));
      await request("https://api.clockify.me/api/v1/x");
      order.push(workspace);
    };
    await Promise.all([send("a"), send("b")]);
    expect(order).toEqual(["b", "a"]);
    expect(performance.now() - started).toBeGreaterThanOrEqual(900);
  });

  it("reports failed and aborted requests, pauses on 429 and forgets idle workspaces", async () => {
    let time = 0;
    const events: AddonEvent[] = [];
    const budget = createRequestBudget(
      { perSecond: 1 },
      { now: () => time, observe: (event) => events.push(event) },
    );
    const failing = budget.wrap("w", () => Promise.reject(new TypeError("offline")));
    await expect(failing(new Request("https://api.clockify.me/api/v1/x?token=1"))).rejects.toThrow(
      "offline",
    );
    expect(events.at(-1)).toMatchObject({ type: "clockify", path: "/api/v1/x", status: "error" });

    time = 2_000;
    const limited = budget.wrap("w", async () => new Response(null, { status: 429 }));
    expect((await limited("not a url", { method: "POST" })).status).toBe(429);
    expect(events.at(-2)).toEqual({ type: "rate-limited", workspaceId: "w", pauseMs: 1000 });
    expect(events.at(-1)).toMatchObject({ path: "", status: 429 });

    const aborted = AbortSignal.abort();
    await expect(
      budget.wrap("w", async () => new Response(null))("https://api.clockify.me/x", {
        signal: aborted,
      }),
    ).rejects.toThrow();

    time = 10_000;
    for (let index = 0; index < 1_001; index++)
      await budget.wrap(
        `idle-${index}`,
        async () => new Response(null),
      )("https://api.clockify.me/x");
    time = 20_000;
    await budget.wrap("fresh", async () => new Response(null))("https://api.clockify.me/x");

    const metrics = createMetrics();
    for (const event of events) metrics.record(event);
    expect(metrics.snapshot()).toMatchObject({ clockifyErrors: 2, rateLimited: 1 });
  });

  it("never sweeps a lane that has a waiter, even when its timer is late (TLA-TS-01 V3)", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    let time = 0;
    const budget = createRequestBudget({ perSecond: 1 }, { now: () => time });
    const dispatched: number[] = [];
    const first = budget.wrap("w1", async () => {
      dispatched.push(time);
      return new Response(null);
    });
    const url = "https://api.clockify.me/api/v1/x";
    await first(url);
    // The second request of w1 waits for the next window; its timer runs late.
    const waiting = first(url);
    await vi.advanceTimersByTimeAsync(0);
    time = 3_000;
    // 1,000 other workspaces fill the map, so creating each new lane sweeps idle ones.
    for (let index = 0; index < 1_000; index++)
      await budget.wrap(`other-${index}`, async () => new Response(null))(url);
    // A third request of w1 joins the waiting lane instead of a fresh lane with an empty window.
    const third = first(url);
    await vi.advanceTimersByTimeAsync(1_001);
    await waiting;
    time = 4_001;
    await vi.advanceTimersByTimeAsync(1_001);
    await third;
    expect(dispatched).toEqual([0, 3_000, 4_001]);
    for (let index = 1; index < dispatched.length; index++)
      expect(dispatched[index]! - dispatched[index - 1]!).toBeGreaterThanOrEqual(1_001);
  });

  it("in a request, sends a read answered 429 again after the pause, at most twice, and never a write", async () => {
    let time = 0;
    const budget = createRequestBudget({ perSecond: 50 }, { now: () => (time += 250) });
    const answers = (statuses: number[], waiting: Waiting = "person") => {
      const sent: string[] = [];
      const transport = budget.wrap(
        "w",
        async (_input, init) => {
          sent.push(init?.method ?? "GET");
          return new Response("{}", {
            status: statuses.shift() ?? 200,
            headers: { "Retry-After": "0" },
          });
        },
        { time: new RequestTime(waiting, performance.now()) },
      );
      return { sent, transport };
    };
    const recovered = answers([429]);
    expect((await recovered.transport("https://api.clockify.me/api/v1/x")).status).toBe(200);
    expect(recovered.sent).toEqual(["GET", "GET"]);

    const exhausted = answers([429, 429, 429, 429]);
    expect((await exhausted.transport("https://api.clockify.me/api/v1/x")).status).toBe(429);
    expect(exhausted.sent).toHaveLength(3);

    const write = answers([429]);
    const posted = await write.transport("https://api.clockify.me/api/v1/x", { method: "POST" });
    expect(posted.status).toBe(429);
    expect(write.sent).toEqual(["POST"]);

    // Clockify sends a webhook again.
    const once = answers([429], "webhook");
    expect((await once.transport("https://api.clockify.me/api/v1/x")).status).toBe(429);
    expect(once.sent).toEqual(["GET"]);
  });

  for (const [name, open] of [
    [
      "sqlite",
      async () => {
        const file = `${tmpdir()}/budget-${crypto.randomUUID()}.db`;
        const dbs = [createSqliteDatabase(file), createSqliteDatabase(file)];
        onTestFinished(() => {
          for (const db of dbs) db.close();
          rmSync(file, { force: true });
        });
        return dbs;
      },
    ],
    ["postgres", () => postgresPools(2)],
  ] as const) {
    it(`keeps two budgets on one shared store under the limit together (${name})`, async (test) => {
      const dbs = await open();
      if (!dbs) return test.skip();
      await dbs[0]!.run(sql(REQUEST_BUDGET_TABLE_SQL));
      const perSecond = 20;
      const url = "https://api.clockify.me/api/v1/x";
      const sent: number[] = [];
      const send = async () => {
        sent.push(performance.now());
        return new Response(null);
      };
      const burst = (budgets: ReturnType<typeof createRequestBudget>[]) =>
        Promise.all(
          budgets.flatMap((budget) =>
            Array.from({ length: perSecond }, () => budget.wrap("w", send)(url)),
          ),
        );
      // Two per-process budgets together send more than the limit in one window.
      await burst([createRequestBudget({ perSecond }), createRequestBudget({ perSecond })]);
      expect(maxInWindow(sent)).toBeGreaterThan(perSecond);
      sent.length = 0;
      const slots: number[] = [];
      await burst(dbs.map((db) => sharedBudget(perSecond, sqlRequestBudget(db), slots)));
      expect(sent).toHaveLength(2 * perSecond);
      // The reserved slots count, not the moments of sending: on a busy machine a timer fires late, and two sends meet.
      expect(slots).toHaveLength(2 * perSecond);
      expect(maxInWindow(slots)).toBeLessThanOrEqual(perSecond);
    });
  }

  it("adds one request to a second at most for each process that is held up", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    vi.setTimerTickMode("nextTimerAsync");
    onTestFinished(() => void vi.useRealTimers());
    let next = 0;
    const store: SharedRequestBudget = {
      async take(_workspaceId, interval) {
        const at = Math.max(next, performance.now());
        next = at + interval;
        return { at, wait: at - performance.now() };
      },
    };
    const slots: number[] = [];
    const sent: number[] = [];
    // The first request of two processes goes out 900 ms after its slot. The third process takes the slots between.
    const requests = [900, 900, 0].flatMap((late) => {
      const send = sharedBudget(20, store, slots, late).wrap("w", async () => {
        sent.push(performance.now());
        return new Response(null);
      });
      return Array.from({ length: 30 }, () => send("https://api.clockify.me/api/v1/x"));
    });
    await Promise.all(requests);
    expect(sent).toHaveLength(90);
    expect(maxInWindow(slots)).toBe(19);
    expect(maxInWindow(sent)).toBe(19 + 2);
  });

  it("reserves the next slot in one query, and none behind a slot from before the clock was set back", async () => {
    const db = createSqliteDatabase(":memory:");
    onTestFinished(() => db.close());
    await db.run(sql(REQUEST_BUDGET_TABLE_SQL));
    const budget = sqlRequestBudget(db);
    const first = (await budget.take("w", 500))!;
    expect(first.wait).toBe(0);
    const second = (await budget.take("w", 500))!;
    expect(second.at).toBe(first.at + 500);
    expect(second.wait).toBeGreaterThan(400);
    await db.run(sql("UPDATE clockify_addon_request_budget SET next_at = next_at + 3600000"));
    expect((await budget.take("w", 500))!.wait).toBe(0);
  });

  it("spaces the requests of a test whose timers run on another clock than the database", async () => {
    const db = createSqliteDatabase(":memory:");
    onTestFinished(() => db.close());
    await db.run(sql(REQUEST_BUDGET_TABLE_SQL));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    vi.setTimerTickMode("nextTimerAsync");
    onTestFinished(() => void vi.useRealTimers());
    const budget = createRequestBudget({ perSecond: 40 }, { shared: sqlRequestBudget(db) });
    const sent: number[] = [];
    const send = budget.wrap("w", async () => {
      sent.push(performance.now());
      return new Response(null);
    });
    for (let index = 0; index < 200; index++) await send("https://api.clockify.me/api/v1/x");
    // The database's clock hardly moves here. So a request neither waits for it, nor goes out with the one before.
    const gaps = sent.slice(1).map((at, index) => at - sent[index]!);
    expect(Math.max(...gaps)).toBe(27);
    expect(sent.at(-1)! - sent[0]!).toBeGreaterThan(190 * 27);
  });

  it("gives no slot to a run that lost its job, and says why", async () => {
    const db = createSqliteDatabase(":memory:");
    onTestFinished(() => db.close());
    await db.run(sql(REQUEST_BUDGET_TABLE_SQL));
    let owns = 1;
    const run = {
      check: async () => {
        if (!owns) throw new JobFenceError("lost-lease");
      },
      owned: () => sql("SELECT 1 WHERE ? = 1", [owns]),
    };
    for (const shared of [undefined, sqlRequestBudget(db)]) {
      owns = 1;
      const events: AddonEvent[] = [];
      const budget = createRequestBudget({}, { shared, observe: (event) => events.push(event) });
      const send = vi.fn(async () => {
        // The run loses its job while the next request waits in line.
        owns = 0;
        return new Response(null);
      });
      const request = budget.wrap("w", send, { owner: run });
      const url = "https://api.clockify.me/api/v1/x";
      const [first, second] = await Promise.allSettled([request(url), request(url)]);
      expect(first.status).toBe("fulfilled");
      expect(second).toMatchObject({ status: "rejected", reason: { reason: "lost-lease" } });
      expect(send).toHaveBeenCalledOnce();
      expect(events).toHaveLength(1);
    }
  });

  it("ends all waiting requests of a run that lost its job at once, and goes on with the others", async () => {
    let time = 0;
    const budget = createRequestBudget({ perSecond: 1 }, { now: () => time });
    let owns = true;
    const check = vi.fn(async () => {
      if (!owns) throw new JobFenceError("shutting-down");
    });
    const send = vi.fn(async () => new Response(null));
    const run = budget.wrap("w", send, { owner: { check, owned: () => sql("SELECT 1") } });
    const page = budget.wrap("w", send);
    const url = "https://api.clockify.me/api/v1/x";
    await run(url);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const waiting = Promise.allSettled([run(url), run(url), run(url)]);
    const other = page(url);
    await vi.advanceTimersByTimeAsync(1);
    owns = false;
    time += 1_001;
    await vi.advanceTimersByTimeAsync(1_001);
    // The first one in line asked. The others end with its answer.
    expect((await waiting).map(({ status }) => status)).toEqual(Array(3).fill("rejected"));
    expect(check).toHaveBeenCalledTimes(2);
    expect((await other).status).toBe(200);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("shares the budget by default on D1 and PostgreSQL only, and needs a database to share", () => {
    const db = (dialect: SqlDatabase["dialect"]) => ({ dialect }) as SqlDatabase;
    expect(sharedRequestBudget(db("postgres"), undefined)).toBeDefined();
    expect(sharedRequestBudget(db("d1"), undefined)).toBeDefined();
    expect(sharedRequestBudget(db("sqlite"), undefined)).toBeUndefined();
    expect(sharedRequestBudget(db("sqlite"), true)).toBeDefined();
    expect(sharedRequestBudget(db("postgres"), false)).toBeUndefined();
    expect(sharedRequestBudget(undefined, undefined)).toBeUndefined();
    expect(() => sharedRequestBudget(undefined, true)).toThrow(/needs a database store/);
  });

  it("writes one JSON line per event to stdout by default", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    onTestFinished(() => log.mockRestore());
    jsonLogger()({ type: "rate-limited", workspaceId: "w", pauseMs: 5 });
    expect(JSON.parse(log.mock.calls[0]![0] as string)).toMatchObject({ type: "rate-limited" });
  });
});
