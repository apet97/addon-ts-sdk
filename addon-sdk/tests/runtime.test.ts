import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { runMixedConsumer } from "../scripts/verify-package-consumer.mjs";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { createClockifyStores } from "../src/stores/schema";
import { createSqliteDatabase, sql } from "../src/stores/sqlite";
import {
  component,
  defineAddon,
  hostedSettings,
  job,
  webhook,
  type AddonJobs,
  type CompiledAddon,
} from "../src/define";
import { serve } from "../src/runtime/node";
import { worker } from "../src/runtime/worker";
import { buildInstalledPayload, generateTestKeys, signTestToken } from "../src/testing";

const root = resolve(__dirname, "..");
const parentOrigin = "https://app.clockify.me";
const developerOrigin = "https://developer.clockify.me";
const origin = "https://demo.example";
const definition = { key: "demo", name: "Demo" };
const env = { CLOCKIFY_PARENT_ORIGIN: parentOrigin, PUBLIC_BASE_URL: origin };
const local = { ...env, PORT: "0", DATABASE_PATH: ":memory:", ALLOW_EPHEMERAL_STORAGE: "true" };

function latch() {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { ready, release };
}

describe("Node runtime", { timeout: 20000 }, () => {
  it("mixes CommonJS definitions and SQLite with ESM serve and define in either direction", async () => {
    const dir = mkdtempSync(resolve(root, ".mixed-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const branches = (name: string) => ({
      import: "./" + name + ".mjs",
      require: "./" + name + ".cjs",
    });
    writeFileSync(
      resolve(dir, "package.json"),
      JSON.stringify({
        name: "@apet97/clockify-addon-sdk",
        exports: { ".": branches("index"), "./*": branches("*") },
      }),
    );
    for (const format of ["esm", "cjs"] as const) {
      await build({
        absWorkingDir: root,
        entryPoints: {
          index: "src/index.ts",
          adapters: "src/adapters/index.ts",
          clockify115: "src/clockify115/index.ts",
          define: "src/define/index.ts",
          jobs: "src/jobs/index.ts",
          "runtime/node": "src/runtime/node.ts",
          "stores/sqlite": "src/stores/sqlite.ts",
          testing: "src/testing/index.ts",
        },
        outdir: dir,
        outExtension: { ".js": format === "esm" ? ".mjs" : ".cjs" },
        format,
        minify: true,
        bundle: true,
        packages: "external",
        platform: "node",
      });
    }
    runMixedConsumer(dir);
  });

  it("preserves trusted request IDs before the Node runtime dispatches", async () => {
    const app = await serve(defineAddon(definition), {
      env: local,
      maxBodyBytes: 2,
      trustIncomingRequestId: true,
    });
    try {
      const response = await fetch(app.url + "/manifest", {
        method: "POST",
        body: "large",
        headers: { "Request-Id": "trace" },
      });
      expect(response.status).toBe(413);
      expect(response.headers.get("request-id")).toBe("trace");
    } finally {
      await app.close();
    }
  });

  it("uses the same signed routes on a real ephemeral listener and drains interrupted work", async () => {
    const onError = vi.fn();
    const entered = latch(),
      release = latch();
    let admission!: Awaited<ReturnType<AddonJobs["start"]>>;
    const addon = defineAddon({
      ...definition,
      store: "sqlite",
      components: {
        error: component.sidebar({
          handler: async () => {
            throw new Error("auth_token=synthetic-private-value");
          },
        }),
      },
      jobs: {
        pending: job({
          async run() {
            entered.release();
            await release.ready;
          },
        }),
      },
      async onInstalled(ctx) {
        admission = await ctx.jobs.start("pending");
      },
    });
    const { manifest } = await addon.compile({ publicOrigin: origin });
    let url = "";
    const emulator = emulateAddon({
      manifest,
      handler: (request) => {
        const location = new URL(request.url);
        return fetch(url + location.pathname + location.search, request);
      },
    });
    const signals = ["SIGTERM", "SIGINT"] as const;
    const before = signals.map((name) => process.listenerCount(name));
    const running = await serve(addon, {
      env: local,
      onError,
      publicKey: emulator.publicKeyPem,
      jobOptions: { shutdownWaitMs: 0 },
    });
    url = running.url;
    onTestFinished(async () => {
      release.release();
      await running.close();
      await emulator.close();
    });
    expect(running.port).toBeGreaterThan(0);
    expect(url).toBe("http://127.0.0.1:" + running.port);
    expect(signals.map((name) => process.listenerCount(name))).toEqual(before.map((n) => n + 1));
    const health = await fetch(url + "/healthz", { headers: { "Request-Id": "untrusted" } });
    expect(health.headers.get("Request-Id")).toMatch(/^[a-f0-9-]{36}$/);
    expect(await health.json()).toEqual({ status: "ok" });
    expect(await (await fetch(url + "/manifest")).json()).toEqual(manifest);
    const db = running.addon.stores.db!;
    expect(db.dialect).toBe("sqlite");
    expect(
      await db.run(sql("SELECT DISTINCT namespace FROM clockify_migrations ORDER BY namespace")),
    ).toEqual([{ namespace: "clockify-sdk" }, { namespace: "clockify-sdk-jobs" }]);
    expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
    if (admission.status !== "started") throw new Error(admission.reason);
    await entered.ready;
    const errorPage = await emulator.sendComponent();
    expect(errorPage.status).toBe(500);
    expect(errorPage.headers.has("request-id")).toBe(true);
    expect(await errorPage.text()).toBe("Internal Server Error");
    expect(onError).toHaveBeenCalledOnce();
    const [error, context] = onError.mock.calls[0];
    expect(error.message).toBe("[redacted]");
    expect(error.stack).toBeUndefined();
    expect(context).toEqual({
      source: "router",
      request: { method: "GET", path: "/components/error", headers: {} },
    });
    await Promise.all([running.close(), running.close()]);
    expect(await admission.completion).toMatchObject({
      status: "interrupted",
      reason: "shutting-down",
    });
    expect(running.server.listening).toBe(false);
    expect(running.addon.jobs.accepting).toBe(false);
    expect(
      (await running.addon.handle({ path: "/healthz", method: "GET", headers: {} })).status,
    ).toBe(503);
    expect(signals.map((name) => process.listenerCount(name))).toEqual(before);
    await expect(db.run(sql("SELECT 1"))).rejects.toThrow();
  });

  it.each(["SIGTERM", "SIGINT"] as const)("drains through its own %s listener", async (signal) => {
    const previous = process.listeners(signal);
    const onError = vi.fn();
    const app = await serve(defineAddon(definition), { env: local, onError });
    onTestFinished(() => app.close().catch(() => {}));
    const stop = process.listeners(signal).find((listener) => !previous.includes(listener));
    if (!stop) throw new Error("Missing shutdown listener.");
    if (signal === "SIGINT") {
      const db = app.addon.stores.db!;
      const close = db.close!.bind(db);
      vi.spyOn(db, "close").mockImplementation(async () => {
        await close();
        throw new Error("auth_token=shutdown-test");
      });
    }
    stop(signal);
    if (signal === "SIGTERM") {
      await app.close();
      expect(onError).not.toHaveBeenCalled();
    } else {
      await expect(app.close()).rejects.toThrow();
      expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: "[redacted]" }), {
        source: "node-http-adapter",
      });
    }
    expect(app.server.listening).toBe(false);
    expect(process.listeners(signal)).toEqual(previous);
  });

  it.each(["lookup", "lease", "begin", "timeout"] as const)(
    "keeps owned SQLite open through a stalled %s admission",
    async (phase) => {
      const paused = latch(),
        resume = latch();
      const run = vi.fn();
      const running = await serve(
        defineAddon({
          ...definition,
          jobs: { sync: job({ run }) },
        }),
        {
          env: local,
          listener: false,
          jobOptions: { shutdownWaitMs: phase === "timeout" ? 20 : 1000 },
        },
      );
      const { stores, jobs } = running.addon;
      const db = stores.db!;
      const ids = { workspaceId: "W", addonId: "A" };
      await stores.installations.save({ ...buildInstalledPayload(ids), installedAt: 1 });
      const service = jobs.forInstallation(ids, async () => {
        throw Error("unexpected admission");
      });
      if (phase === "lease")
        await db.run(
          sql(
            `INSERT INTO clockify_job_subjects
          (id,workspace_id,addon_id,kind,state,revision,data_json,created_at,updated_at,generation,creation)
          VALUES (?,'W','A',?,'idle',0,'{}',1,1,?,'store')`,
            [
              JSON.stringify(["W", "A", "task"]),
              JSON.stringify(["sync", "run"]),
              crypto.randomUUID(),
            ],
          ),
        );
      const execute = db.run,
        atomic = db.atomic;
      const close = vi.spyOn(db, "close");
      vi.spyOn(db, "run").mockImplementation(async (statement) => {
        const rows = await execute(statement);
        if (
          (phase === "lease" && statement.sql.startsWith("INSERT INTO clockify_job_leases")) ||
          (phase === "lookup" && statement.sql.startsWith("SELECT kind, generation"))
        ) {
          paused.release();
          await resume.ready;
        }
        return rows;
      });
      vi.spyOn(db, "atomic").mockImplementation(async (queries) => {
        if (queries.some((q) => q.sql.includes("INSERT INTO clockify_job_receipts"))) {
          paused.release();
          await resume.ready;
        }
        return atomic(queries);
      });
      const start = service.start("sync", { subjectId: "task" });
      await Promise.race([start, paused.ready]);
      const closing = running.close();
      try {
        if (phase === "timeout") {
          await expect(closing).rejects.toMatchObject({
            name: "JobAdmissionTimeoutError",
            settled: expect.any(Promise),
          });
        } else {
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
        expect(close).not.toHaveBeenCalled();
        expect(await execute(sql("SELECT 1 AS ok"))).toEqual([{ ok: 1 }]);
      } finally {
        resume.release();
        await closing.catch(() => {});
      }
      expect(await start).toMatchObject({ status: "refused", reason: "shutting-down" });
      expect(run).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
      await expect(execute(sql("SELECT 1"))).rejects.toThrow(/not open/);
    },
  );

  it.each([1, 2])("stops before user code when shutdown follows fence %i", async (target) => {
    let fences = 0;
    let stopAfterCheck = false;
    const run = vi.fn();
    const runtime = await serve(defineAddon({ ...definition, jobs: { task: job({ run }) } }), {
      env: local,
      listener: false,
      jobOptions: {
        autoRenew: false,
        now() {
          if (stopAfterCheck) {
            stopAfterCheck = false;
            queueMicrotask(() => void runtime.addon.jobs.shutdown());
          }
          return 1;
        },
      },
    });
    try {
      const { jobs, stores } = runtime.addon;
      const db = stores.db!;
      const ids = { workspaceId: "W", addonId: "A" };
      await stores.installations.save({ ...buildInstalledPayload(ids), installedAt: 1 });
      const execute = db.run;
      vi.spyOn(db, "run").mockImplementation(async (statement) => {
        const rows = await execute(statement);
        if (statement.sql.startsWith("SELECT l.owner, l.confirmed_until") && ++fences === target)
          stopAfterCheck = true;
        return rows;
      });
      const bind = vi.fn().mockResolvedValue({ clockify: {}, settings: {} });
      const started = await jobs.forInstallation(ids, bind).start("task");
      if (started.status !== "started") throw Error(started.reason);
      expect(await started.completion).toMatchObject({
        status: "interrupted",
        reason: "shutting-down",
      });
      expect(fences).toBe(target);
      expect(bind).toHaveBeenCalledTimes(target - 1);
      expect(run).not.toHaveBeenCalled();
    } finally {
      await runtime.close();
    }
  });

  it.each(["shutdown", "takeover"])(
    "rechecks the job fence after binding stalls across %s",
    async (cause) => {
      const paused = latch(),
        resume = latch();
      const run = vi.fn();
      const runtime = await serve(defineAddon({ ...definition, jobs: { task: job({ run }) } }), {
        env: local,
        listener: false,
        jobOptions: { autoRenew: false, shutdownWaitMs: 30 },
      });
      const { jobs, stores } = runtime.addon;
      const db = stores.db!;
      const ids = { workspaceId: "W", addonId: "A" };
      await stores.installations.save({ ...buildInstalledPayload(ids), installedAt: 1 });
      const bind = vi.fn().mockImplementation(async () => {
        const settings = await stores.settings.load(ids.workspaceId, ids.addonId);
        paused.release();
        await resume.ready;
        return { clockify: {}, settings: settings?.values };
      });
      const service = jobs.forInstallation(ids, bind);
      const start = await service.start("task");
      if (start.status !== "started") throw Error(start.reason);
      try {
        await Promise.race([paused.ready, start.completion]);
        expect(bind).toHaveBeenCalledOnce();
        if (cause === "shutdown") {
          await runtime.close();
          await expect(db.run(sql("SELECT 1"))).rejects.toThrow(/not open/);
        } else {
          await db.run(sql("UPDATE clockify_job_leases SET owner = 'peer'"));
        }
        resume.release();
        expect(await start.completion).toMatchObject({
          status: "interrupted",
          reason: cause === "shutdown" ? "shutting-down" : "lost-lease",
        });
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(run).not.toHaveBeenCalled();
      } finally {
        resume.release();
        await runtime.close();
      }
    },
  );

  it("closes active HTTP connections at the shared shutdown deadline", async () => {
    const entered = latch(),
      resume = latch();
    const app = await serve(defineAddon(definition), {
      env: local,
      jobOptions: { shutdownWaitMs: 40 },
    });
    const force = vi.spyOn(app.server, "closeAllConnections");
    app.addon.registerHandler("/pending", "GET", async () => {
      entered.release();
      await resume.ready;
      return { status: 200 };
    });
    const pending = fetch(app.url + "/pending").then(
      () => "returned",
      () => "closed",
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([entered.ready, pending]);
      const close = app.close();
      expect(app.close()).toBe(close);
      await Promise.race([
        close,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error("HTTP drain stalled")), 500);
        }),
      ]);
      expect(force).toHaveBeenCalledOnce();
      expect(app.server.listening).toBe(false);
      expect(await pending).toBe("closed");
      expect(app.addon.jobs.accepting).toBe(false);
    } finally {
      clearTimeout(timer);
      resume.release();
      await app.close();
    }
  });

  it("repairs a stale receipt before the replacement server becomes ready", async () => {
    const db = createSqliteDatabase(":memory:");
    const resume = latch(),
      entered = latch();
    let time = 100;
    let jobs!: AddonJobs;
    const addon = defineAddon({
      ...definition,
      store: "sqlite",
      jobs: {
        sync: job({
          async run() {
            entered.release();
            await resume.ready;
          },
        }),
      },
      onInstalled(ctx) {
        jobs = ctx.jobs;
      },
    });
    const options = {
      env,
      db,
      listener: false,
      now: () => time,
      jobOptions: { leaseMs: 100, autoRenew: false },
    };
    const { manifest } = await addon.compile({ publicOrigin: origin });
    const emulator = emulateAddon({ manifest, handler: (req) => first.addon.fetchHandler(req) });
    const first: Awaited<ReturnType<typeof serve>> = await serve(addon, {
      ...options,
      publicKey: emulator.publicKeyPem,
    });
    onTestFinished(async () => {
      resume.release();
      await first.close();
      await emulator.close();
      db.close();
    });
    expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
    const admission = await jobs.start("sync");
    if (admission.status !== "started") throw new Error(admission.reason);
    await entered.ready;
    time += 101;
    const replacement = await serve(addon, options);
    try {
      expect(await db.run(sql("SELECT status FROM clockify_job_receipts"))).toEqual([
        { status: "interrupted" },
      ]);
      expect(await db.run(sql("SELECT state FROM clockify_job_subjects"))).toEqual([
        { state: "interrupted" },
      ]);
      resume.release();
      expect(await admission.completion).toMatchObject({ status: "interrupted" });
    } finally {
      await replacement.close();
    }
  });

  it("resolves a loopback origin from the bound port, and never takes the origin from Host", async () => {
    const running = await serve(defineAddon({ ...definition, store: "memory" }), {
      port: 0,
      env: { CLOCKIFY_PARENT_ORIGIN: parentOrigin, ALLOW_LOCAL_REQUEST_ORIGIN: "true" },
    });
    onTestFinished(() => running.close());
    const response = await fetch(running.url + "/manifest", {
      headers: { host: "example.invalid" },
    });
    expect(await response.json()).toMatchObject({ baseUrl: running.url });
    expect(running.addon.stores.db).toBeUndefined();
    expect((await fetch(running.url + "/healthz")).status).toBe(200);
  });

  it("supports listener-free startup, trusted request IDs and a borrowed store", async () => {
    const db = createSqliteDatabase(":memory:");
    const app = defineAddon({ ...definition, store: "sqlite" });
    const first = await serve(app, { db, env, listener: false });
    await first.close();
    const stores = createClockifyStores(db);
    const runtime = await serve(app, {
      env,
      stores,
      listener: false,
      trustIncomingRequestId: true,
    });
    onTestFinished(() => runtime.close());
    expect(runtime.server.listening).toBe(false);
    const request = new Request(origin + "/healthz", { headers: { "request-id": "trace-1" } });
    const result = await runtime.addon.fetchHandler(request);
    expect(result.status).toBe(200);
    expect(result.headers.get("request-id")).toBe("trace-1");
    db.close();
    expect((await runtime.addon.fetchHandler(request)).status).toBe(503);
  });

  it("uses an injected pool or loads pg only when a database URL is selected", async () => {
    const query = vi.fn(async (_query: string) => ({ rows: [] }));
    const release = vi.fn();
    const connect = vi.fn(async () => ({ query, release }));
    const end = vi.fn(async () => {});
    const pg = vi.fn();
    vi.doMock("pg", () => ({
      Pool: class {
        constructor(config: object) {
          pg(config);
        }
        connect = connect;
        end = end;
      },
    }));
    onTestFinished(() => {
      vi.doUnmock("pg");
    });
    const compiled = defineAddon({ ...definition, store: "postgres" });
    const injected = await serve(compiled, { env, listener: false, pool: { connect } });
    expect(injected.addon.stores.db?.dialect).toBe("postgres");
    expect(
      query.mock.calls.some(([sql]) =>
        sql.includes("CREATE TABLE IF NOT EXISTS clockify_installations"),
      ),
    ).toBe(true);
    expect(release).toHaveBeenCalled();
    await injected.close();
    expect(pg).not.toHaveBeenCalled();
    const url = "postgres://localhost/offline";
    const managed = await serve(compiled, { env: { ...env, DATABASE_URL: url }, listener: false });
    expect(pg).toHaveBeenCalledWith({ connectionString: url });
    await managed.close();
    expect(end).toHaveBeenCalledOnce();
  });

  it.each([undefined, "", "  "])(
    "fails startup without a usable parent origin (%j)",
    async (value) => {
      const vars = { ...local, CLOCKIFY_PARENT_ORIGIN: value };
      const addon = defineAddon({ ...definition, store: "memory" });
      await expect(serve(addon, { env: vars, listener: false })).rejects.toThrow(
        /CLOCKIFY_PARENT_ORIGIN/,
      );
      const runtime = worker(addon);
      const health = new Request(origin + "/healthz");
      expect((await runtime.fetch(health, vars)).status).toBe(503);
      expect((await runtime.fetch(health, env)).status).toBe(200);
    },
  );

  it.each([
    [{ CLOCKIFY_PARENT_ORIGIN: developerOrigin }, /DEVELOPER_MODE=true/],
    [{ DEVELOPER_MODE: "true" }, /only with/],
  ])("fails startup when developer mode and the parent origin disagree (%j)", async (override, message) => {
    const vars = { ...local, ...override };
    const addon = defineAddon({ ...definition, store: "memory" });
    await expect(serve(addon, { env: vars, listener: false })).rejects.toThrow(message);
    const runtime = worker(addon);
    const health = new Request(origin + "/healthz");
    expect((await runtime.fetch(health, vars)).status).toBe(503);
    const developer = { ...vars, CLOCKIFY_PARENT_ORIGIN: developerOrigin, DEVELOPER_MODE: "true" };
    expect((await runtime.fetch(health, developer)).status).toBe(200);
  });

  it("rejects invalid startup configuration and incompatible runtimes", async () => {
    const addon = defineAddon(definition);
    for (const options of [
      { env: { ...env, PORT: "-1" } },
      { env: { ...env, PORT: "65536" } },
      { env: { ...env, ALLOW_EPHEMERAL_STORAGE: "maybe" } },
      { env: { ...env, CLOCKIFY_PARENT_ORIGIN: parentOrigin + "/bad" } },
      { env },
      { env: {} },
    ])
      await expect(serve(addon, { ...options, listener: false })).rejects.toThrow();
    await expect(serve(addon, { env: { ...env, PORT: 80 }, listener: false })).rejects.toThrow(
      /string for PORT/,
    );
    await expect(
      serve(defineAddon({ ...definition, store: "postgres" }), { env, listener: false }),
    ).rejects.toThrow(/pool/);
    await expect(
      serve(defineAddon({ ...definition, store: "d1" }), { env, listener: false }),
    ).rejects.toThrow(/Incompatible/);
    expect(() => worker(defineAddon({ ...definition, store: "sqlite" }))).toThrow(/Incompatible/);
    expect(() => worker(defineAddon({ ...definition, runtime: "node", store: "memory" }))).toThrow(
      /Incompatible/,
    );
    await expect(
      serve(defineAddon({ ...definition, store: "sqlite" }), {
        env,
        store: "memory",
        listener: false,
      }),
    ).rejects.toThrow(/Incompatible/);
  });
});

function miniflare(script = 'export default { fetch(){ return new Response("ok"); } }') {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      script,
      modules: true,
      compatibilityDate: "2026-08-01",
      d1Databases: { DB: "first", OTHER: "second" },
      bindings: env,
    }),
  );
  onTestFinished(() => mf.dispose());
  return mf;
}

const health = () => new Request(origin + "/healthz");

function tracked(addon: CompiledAddon) {
  return { ...addon, instantiate: vi.fn(addon.instantiate) };
}

describe("Worker runtime", { timeout: 20000 }, () => {
  it("refuses a real workerd 302 without contacting its target and accepts a later 200", async () => {
    const bundle = await build({
      stdin: {
        contents: `import { createBridgeGuard, compileManifestScopeGuard } from "./src/clockify115/guard";
          const origins = { api: "https://api.example", reports: "https://reports.example" };
          const scopeGuard = compileManifestScopeGuard({
            scopes: ["PROJECT_READ"],
            operations: [{ operation: "projects.list", method: "GET", service: "regular",
              path: "/workspaces/{workspaceId}/projects",
              addonScope: { status: "documented", scope: "PROJECT_READ" } }]
          });
          const send = createBridgeGuard({ workspaceId: "w", origins, scopeGuard });
          export default {
            async fetch() {
              try {
                return await send(origins.api + "/workspaces/w/projects");
              } catch (error) {
                return Response.json({ name: error.name, message: error.message });
              }
            }
          };`,
        resolveDir: root,
      },
      format: "esm",
      platform: "browser",
      bundle: true,
      write: false,
    });
    const requests: string[] = [];
    const mf = new Miniflare(
      convertV4MiniflareOptions({
        script: bundle.outputFiles[0].text,
        modules: true,
        compatibilityDate: "2026-08-01",
        outboundService(request) {
          requests.push(request.url);
          return requests.length === 1
            ? Response.redirect("https://target.example", 302)
            : new Response("projects");
        },
      }),
    );
    onTestFinished(() => mf.dispose());
    const response = await mf.dispatchFetch(origin);
    expect(await response.json()).toEqual({
      name: "BridgeGuardError",
      message: "The Clockify request must not follow redirects.",
    });
    expect(requests).toEqual(["https://api.example/workspaces/w/projects"]);
    const next = await mf.dispatchFetch(origin);
    expect(next.status).toBe(200);
    expect(await next.text()).toBe("projects");
    expect(requests).toEqual([
      "https://api.example/workspaces/w/projects",
      "https://api.example/workspaces/w/projects",
    ]);
  });

  it("shares concurrent startup and migrations by D1 binding, origins and developer mode", async () => {
    const mf = miniflare();
    const [db, other] = await Promise.all([mf.getD1Database("DB"), mf.getD1Database("OTHER")]);
    const addon = tracked(
      defineAddon({
        ...definition,
        store: "d1",
        runtime: "worker",
        migrations: [
          { version: 1, statements: ["CREATE TABLE app_marker (id INTEGER PRIMARY KEY)"] },
        ],
      }),
    );
    const runtime = worker(addon, { d1Binding: "DATA" });
    const vars = { ...env, DATA: db };
    const results = await Promise.all([
      runtime.fetch(health(), vars),
      runtime.fetch(health(), { ...vars }),
    ]);
    for (const response of results) {
      expect(response.status).toBe(200);
      expect(response.headers.get("request-id")).toBeTruthy();
    }
    expect(addon.instantiate).toHaveBeenCalledOnce();
    expect(
      (
        await db
          .prepare("SELECT DISTINCT namespace FROM clockify_migrations ORDER BY namespace")
          .all()
      ).results,
    ).toEqual([{ namespace: "addon:demo" }, { namespace: "clockify-sdk" }]);
    for (const override of [
      { PUBLIC_BASE_URL: "https://other.example" },
      { CLOCKIFY_PARENT_ORIGIN: "https://euc1.clockify.me" },
      { DEVELOPER_MODE: "true", CLOCKIFY_PARENT_ORIGIN: developerOrigin },
      { DATA: other },
    ])
      expect((await runtime.fetch(health(), { ...vars, ...override })).status).toBe(200);
    expect(addon.instantiate).toHaveBeenCalledTimes(5);
    expect((await runtime.fetch(health(), vars)).status).toBe(200);
    expect(addon.instantiate).toHaveBeenCalledTimes(5);
    expect((await runtime.fetch(health(), { ...env, DB: db })).status).toBe(503);
    expect((await runtime.fetch(health(), { ...env, DATA: {} })).status).toBe(503);
  });

  it("attaches job completion to the originating Worker request", async () => {
    const mf = miniflare();
    const DB = await mf.getD1Database("DB");
    const keys = await generateTestKeys();
    const tasks: Promise<unknown>[] = [];
    const addon = defineAddon({
      ...definition,
      store: "d1",
      jobs: { sync: job({ run: (ctx) => ctx.workspaceId }) },
      async onInstalled(ctx) {
        const admitted = await ctx.jobs.start("sync");
        return { status: admitted.status === "started" ? 202 : 409 };
      },
    });
    const runtime = worker(addon, { publicKey: keys.publicKey });
    async function install(workspaceId: string, index: number) {
      const claims = { workspaceId, addonId: "addon", user: "addon-user-test" };
      const lifecycle = await signTestToken(keys.privateKey, definition.key, claims);
      const authToken = await signTestToken(keys.privateKey, definition.key, {
        ...claims,
        backendUrl: "https://api.clockify.me/api",
        reportsUrl: "https://reports.api.clockify.me",
      });
      const request = new Request(origin + "/lifecycle/installed", {
        method: "POST",
        headers: { "x-addon-lifecycle-token": lifecycle, "content-type": "application/json" },
        body: JSON.stringify(buildInstalledPayload({ ...claims, authToken })),
      });
      return runtime.fetch(
        request,
        { ...env, DB },
        {
          waitUntil(task) {
            tasks[index] = task;
          },
        },
      );
    }
    const results = await Promise.all([install("workspace1", 0), install("workspace2", 1)]);
    expect(results.map((r) => r.status)).toEqual([202, 202]);
    expect(await Promise.all(tasks)).toMatchObject([
      { status: "succeeded", result: "workspace1" },
      { status: "succeeded", result: "workspace2" },
    ]);
  });

  it("retries failed startup, redacts errors, and restricts request-derived origins to local development", async () => {
    const addon = tracked(defineAddon(definition));
    addon.instantiate.mockRejectedValueOnce(new Error("token=private"));
    const onError = vi.fn();
    const runtime = worker(addon, { onError });
    const vars = { ...env, ALLOW_EPHEMERAL_STORAGE: "true" };
    expect((await runtime.fetch(health(), vars)).status).toBe(503);
    expect(onError.mock.calls[0][0].message).toBe("[redacted]");
    expect((await runtime.fetch(health(), vars)).status).toBe(200);
    expect(addon.instantiate).toHaveBeenCalledTimes(2);
    expect((await runtime.fetch(health(), env)).status).toBe(503);
    const localWorker = worker(defineAddon({ ...definition, store: "memory" }), {
      allowLocalRequestOrigin: true,
      parentOrigin,
    });
    const request = new Request("http://localhost:8888/manifest");
    expect(await (await localWorker.fetch(request)).json()).toMatchObject({
      baseUrl: "http://localhost:8888",
    });
    expect((await localWorker.fetch(health())).status).toBe(503);
  });

  it("bundles the full add-on without Node imports and serves a signed lifecycle and page inside workerd", async () => {
    const app = defineAddon({
      ...definition,
      components: {
        page: component.sidebar({ uses: ["workspaces.get"], handler: () => ({ status: 200 }) }),
      },
      settings: hostedSettings({ handler: () => ({ status: 200 }) }),
      webhooks: [webhook({ events: "NEW_TAG", handler: () => ({ status: 200 }) })],
    });
    const { manifest } = await app.compile({ publicOrigin: origin });
    const emulator = emulateAddon({
      manifest,
      handler: async (request) => {
        const received = await mf.dispatchFetch(request.url, {
          method: request.method,
          headers: Object.fromEntries(request.headers),
          body: request.body ? await request.text() : undefined,
        });
        return new Response(received.status === 204 ? null : await received.text(), {
          status: received.status,
        });
      },
    });
    onTestFinished(() => emulator.close());
    const result = await build({
      stdin: {
        contents: `import { defineAddon,component,hostedSettings,webhook } from "./src/define/index.ts";
          import { worker } from "./src/runtime/worker.ts";
          import { defineComponent } from "./src/ui/component.ts";
          const app = defineAddon({
            key:"demo",name:"Demo",store:"d1",
            components:{page:component.sidebar({
              uses:["workspaces.get"],
              handler: async ctx => ({workspace:(await ctx.clockify.workspaces.get()).id})
            })},
            settings: hostedSettings({handler:defineComponent({title:"Settings"})}),
            webhooks:[webhook({events:"NEW_TAG",handler:ctx=>({tag:ctx.payload.id})})]
          });
          export default worker(app,{
            publicKey:${JSON.stringify(emulator.publicKeyPem)},
            fetch: async request => {
              if (!request.headers.get("x-addon-token")) return new Response(null,{status:401});
              return Response.json({id:new URL(request.url).pathname.split("/").at(-1),name:"Demo"});
            }
          });`,
        resolveDir: root,
        loader: "ts",
      },
      format: "esm",
      platform: "browser",
      target: "es2022",
      bundle: true,
      metafile: true,
      write: false,
      minify: true,
    });
    const imports = Object.values(result.metafile.inputs).flatMap((row) =>
      row.imports.map((i) => i.path),
    );
    expect(imports.filter((path) => path.startsWith("node:"))).toEqual([]);
    expect(
      imports.some(
        (path) => path.includes("/stores/sqlite") || path.includes("/adapters/node-http"),
      ),
    ).toBe(false);
    const mf: Miniflare = miniflare(result.outputFiles[0].text);
    expect((await mf.dispatchFetch(origin + "/healthz")).status).toBe(200);
    expect(await (await mf.dispatchFetch(origin + "/manifest")).json()).toEqual(manifest);
    expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
    expect(await (await emulator.sendComponent("/settings")).text()).toContain("<h1>Settings</h1>");
    const tag = await emulator.sendWebhook("NEW_TAG", {
      id: "tag",
      workspaceId: emulator.workspaceId,
    });
    expect(tag.status).toBe(200);
    expect(await tag.json()).toEqual({ tag: "tag" });
    const page = await emulator.sendComponent();
    expect(page.status).toBe(200);
    expect(await page.json()).toEqual({
      workspace: emulator.workspaceId,
    });
    expect((await emulator.sendLifecycle("DELETED")).status).toBe(204);
    expect((await emulator.sendComponent()).status).toBe(403);
  });

  it.each(["esm", "cjs"] as const)(
    "keeps peer dependencies behind lazy imports in %s",
    async (format) => {
      const result = await build({
        stdin: {
          contents: `import {defineAddon} from "./src/define";
            const addon = defineAddon({key:"offline",name:"Offline"});
            addon.fetchHandler({parentOrigin:${JSON.stringify(parentOrigin)}})(new Request("https://offline.example/manifest"))
              .then(r => r.json()).then(manifest => process.stdout.write(manifest.key));`,
          resolveDir: root,
          loader: "ts",
        },
        format,
        platform: "neutral",
        target: "es2022",
        external: ["@apet97/clockify115-sdk/*", "jose"],
        bundle: true,
        metafile: true,
        write: false,
      });
      const imports = Object.values(result.metafile.outputs).flatMap((row) => row.imports);
      expect(imports.map((i) => i.path)).toEqual(
        expect.arrayContaining([
          "@apet97/clockify115-sdk/addon-scopes",
          "@apet97/clockify115-sdk/webhook-codecs",
          "@apet97/clockify115-sdk/create-client",
          "jose",
        ]),
      );
      expect(imports.every((i) => i.kind === "dynamic-import")).toBe(true);
      const input = result.outputFiles[0].text.replaceAll(
        "@apet97/clockify115-sdk/",
        "@absent/clockify115-sdk/",
      );
      const mode = format === "esm" ? "module" : "commonjs";
      expect(
        execFileSync(process.execPath, ["--input-type=" + mode], { input, encoding: "utf8" }),
      ).toBe("offline");
    },
  );
});
