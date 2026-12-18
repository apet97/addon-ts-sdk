import { describe, expect, it, onTestFinished, vi } from "vitest";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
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
  const url = process.env.CLOCKIFY_TEST_POSTGRES_URL;
  if (!url) return undefined;
  const schema = "kit_" + crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
  onTestFinished(async () => {
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  });
  return createPostgresDatabase(pool);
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
      expect(
        await a.emulator.sendWebhook("NEW_TIME_ENTRY", entry(a.ids.workspaceId, "e1")),
      ).toMatchObject({ status: 204 });
      expect(Object.keys(await a.app.residualData(a.ids))).toEqual(
        expect.arrayContaining(["clockify_installations", "clockify_addon_data", "app_notes"]),
      );

      expect((await a.emulator.sendLifecycle("DELETED")).status).toBe(204);
      expect(await a.app.residualData(a.ids)).toEqual({});
      expect(await b.app.residualData(b.ids)).toMatchObject({
        clockify_addon_data: 2,
        app_notes: 1,
      });
      expect((await b.call("read")).body.note).toEqual({ value: "from B" });
      expect(a.app.metrics()).toMatchObject({ lifecycle: { "DELETED 204": 1 } });
    });
  }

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
    expect(maxInWindow(sent)).toBeLessThanOrEqual(20);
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
    expect(maxInWindow(times.a!)).toBeLessThanOrEqual(50);
    expect(Math.max(...times.b!) - Math.min(...times.b!)).toBeLessThan(400);
    expect(() => createRequestBudget({ perSecond: 51 })).toThrow(/from 1 to 50/);
  });
});
