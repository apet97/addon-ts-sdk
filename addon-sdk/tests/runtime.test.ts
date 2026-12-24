import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { Server } from "node:http";
import { connect } from "node:net";
import { resolve } from "node:path";
import { parseEnv } from "node:util";
import { runMixedConsumer } from "../scripts/verify-package-consumer.mjs";
import { build } from "esbuild";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { createClockifyStores } from "../src/stores/schema";
import { createSqliteDatabase, sql } from "../src/stores/sqlite";
import { AddonDefinitionError, component, defineAddon, job, type AddonJobs } from "../src/define";
import { serve } from "../src/runtime/node";
import { worker } from "../src/runtime/worker";
import { buildInstalledPayload } from "../src/testing";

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

  it.each([
    [undefined, {}, "127.0.0.1"],
    [undefined, { LISTEN_HOST: "0.0.0.0" }, "0.0.0.0"],
    ["127.0.0.1", { LISTEN_HOST: "0.0.0.0" }, "127.0.0.1"],
  ])("listens with the host %s and %j on %s", async (host, bindings, address) => {
    const app = await serve(defineAddon({ ...definition, store: "memory" }), {
      port: 0,
      host,
      env: { ...local, ...bindings },
    });
    onTestFinished(() => app.close());
    expect(app.server.address()).toMatchObject({ address });
  });

  it("keeps running when the alert that onError sends fails, and logs both errors", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    onTestFinished(() => log.mockRestore());
    const app = await serve(defineAddon({ ...definition, store: "memory" }), {
      port: 0,
      env: { ...local, ALLOW_LOCAL_REQUEST_ORIGIN: "true" },
      maxBodyBytes: 4,
      async onError() {
        throw new TypeError("fetch failed");
      },
    });
    onTestFinished(() => app.close());
    app.addon.registerHandler("/broken", "GET", () => {
      throw new Error("Page down");
    });
    expect((await fetch(app.url + "/broken")).status).toBe(500);
    await vi.waitFor(() => expect(log).toHaveBeenCalledOnce());
    expect(log.mock.lastCall).toEqual([
      "[clockify-addon] router GET /broken: onError failed for an error [Page down; fetch failed]",
    ]);
    expect((await fetch(app.url + "/healthz")).status).toBe(200);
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

  it.each([
    [{ PUBLIC_BASE_URL: origin }, "max-age=31536000"],
    [{ ALLOW_LOCAL_REQUEST_ORIGIN: "true" }, null],
  ])(
    "sends HSTS with %j as %s on the 413, 400 and 500 that the Node adapter makes itself",
    async (bindings, hsts) => {
      const onError = vi.fn();
      const app = await serve(defineAddon({ ...definition, store: "memory" }), {
        port: 0,
        env: { CLOCKIFY_PARENT_ORIGIN: parentOrigin, ...bindings },
        maxBodyBytes: 4,
        onError,
      });
      onTestFinished(() => app.close());
      const raw = (request: string) =>
        new Promise<[number, string | null]>((resolve, reject) => {
          const socket = connect(app.port, "127.0.0.1", () => socket.end(request));
          let text = "";
          socket.setEncoding("utf8");
          socket.on("data", (chunk) => (text += chunk));
          socket.once("error", reject);
          socket.once("end", () =>
            resolve([
              Number(text.split(" ", 2)[1]),
              /\r\nstrict-transport-security: ([^\r]*)\r\n/i.exec(text)?.[1] ?? null,
            ]),
          );
        });
      const replies: [number, string | null][] = [];
      const oversized = await fetch(app.url + "/manifest", { method: "POST", body: "12345" });
      replies.push([oversized.status, oversized.headers.get("strict-transport-security")]);
      await oversized.text();
      replies.push(
        await raw(
          "POST /manifest HTTP/1.1\r\nHost: localhost\r\nContent-Length: 007\r\nConnection: close\r\n\r\n1234567",
        ),
        await raw("GET //manifest HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"),
      );
      vi.spyOn(app.addon, "handle").mockResolvedValueOnce({ body: new Map() });
      const failed = await fetch(app.url + "/manifest");
      replies.push([failed.status, failed.headers.get("strict-transport-security")]);
      await failed.text();
      expect(replies).toEqual([
        [413, hsts],
        [400, hsts],
        [400, hsts],
        [500, hsts],
      ]);
      expect(onError.mock.calls.map(([, { source }]) => source)).toEqual(["node-http-adapter"]);
    },
  );

  it.each([
    [{ PUBLIC_BASE_URL: origin }, "max-age=31536000"],
    [{ ALLOW_LOCAL_REQUEST_ORIGIN: "true" }, null],
  ])("sends HSTS with %j as %s on the 503 before the add-on starts", async (bindings, hsts) => {
    const compiled = defineAddon({ ...definition, store: "memory" });
    const listen = vi.spyOn(Server.prototype, "listen");
    onTestFinished(() => listen.mockRestore());
    let early: Response | undefined;
    const starting = {
      ...compiled,
      async instantiate(options: Parameters<typeof compiled.instantiate>[0]) {
        const [server] = listen.mock.contexts;
        const address = server instanceof Server && server.address();
        if (!address || typeof address === "string") throw new Error("The listener has no port.");
        early = await fetch(`http://127.0.0.1:${address.port}/manifest`);
        return compiled.instantiate(options);
      },
    };
    const app = await serve(starting, {
      port: 0,
      env: { CLOCKIFY_PARENT_ORIGIN: parentOrigin, ...bindings },
    });
    onTestFinished(() => app.close());
    expect([early?.status, early?.headers.get("strict-transport-security")]).toEqual([503, hsts]);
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
    ).toEqual([
      { namespace: "clockify-sdk" },
      { namespace: "clockify-sdk-jobs" },
      { namespace: "clockify-sdk-kit" },
    ]);
    expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
    if (admission.status !== "started") throw new Error(admission.reason);
    await entered.ready;
    const errorPage = await emulator.sendComponent();
    expect(errorPage.status).toBe(500);
    expect(errorPage.headers.has("request-id")).toBe(true);
    const shown = await errorPage.text();
    expect(shown).toContain("The add-on could not show this page.");
    expect(shown).not.toContain("[redacted]");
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
          timer = setTimeout(() => reject(Error("HTTP drain stalled")), 5_000);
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

  it("listens on the address in LISTEN_HOST, which a container needs", async () => {
    const running = await serve(defineAddon({ ...definition, store: "memory" }), {
      port: 0,
      env: {
        CLOCKIFY_PARENT_ORIGIN: parentOrigin,
        PUBLIC_BASE_URL: origin,
        LISTEN_HOST: "0.0.0.0",
      },
    });
    onTestFinished(() => running.close());
    expect(running.server.address()).toMatchObject({ address: "0.0.0.0" });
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
    const pools: EventEmitter[] = [];
    vi.doMock("pg", () => ({
      Pool: class extends EventEmitter {
        constructor(config: object) {
          super();
          pools.push(this);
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
    const onError = vi.fn();
    const managed = await serve(compiled, {
      env: { ...env, DATABASE_URL: url },
      listener: false,
      onError,
    });
    expect(pg).toHaveBeenCalledWith({ connectionString: url });
    // What pg does when the database ends an idle connection. Without a listener, this throws and ends the process.
    pools[0].emit("error", new Error("terminating connection due to administrator command"));
    expect(onError).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: "terminating connection due to administrator command" }),
      { source: "storage" },
    );
    await managed.close();
    expect(end).toHaveBeenCalledOnce();
  });

  it("names everything that is missing or wrong in one start", async () => {
    const codec = () => {
      throw new AddonDefinitionError("Set ADDON_KEY to 32 random bytes in base64.");
    };
    const compiled = defineAddon({
      ...definition,
      variables: { TEAM: { type: "text", description: "The team." } },
    });
    const vars = { CLOCKIFY_PARENT_ORIGIN: developerOrigin };
    const start = serve(compiled, { env: { ...vars, PORT: "0" }, codec, listener: false });
    const message = await start.then(
      () => "",
      (error: Error) => error.message,
    );
    const lines = (database: string) => [
      "The add-on does not start:",
      expect.stringContaining("PUBLIC_BASE_URL"),
      expect.stringContaining("DEVELOPER_MODE=true"),
      expect.stringContaining(database),
      expect.stringContaining("ADDON_KEY"),
      expect.stringContaining("TEAM"),
    ];
    expect(message.split("\n")).toEqual(lines("DATABASE_PATH"));

    const seen: string[] = [];
    const onError = (error: unknown) => seen.push(String((error as Error).message));
    const runtime = worker(compiled, { codec, onError });
    expect((await runtime.fetch(new Request(origin + "/healthz"), vars)).status).toBe(503);
    expect(seen.join().split("\n")).toEqual(lines("Bind a D1 database"));
  });

  it("starts with the .env of the getting started page and a key", async () => {
    const page = readFileSync(resolve(root, "../docs/getting-started.md"), "utf8");
    const file = parseEnv(/```ini quick-start=node:\.env\n(.*?)```/s.exec(page)?.[1] ?? "");
    expect(file).toHaveProperty("ADDON_KEY", "");
    const app = await serve(defineAddon(definition), {
      env: { ...file, PORT: "0", DATABASE_PATH: ":memory:", ALLOW_EPHEMERAL_STORAGE: "true" },
      listener: false,
    });
    await app.close();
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
  ])(
    "fails startup when developer mode and the parent origin disagree (%j)",
    async (override, message) => {
      const vars = { ...local, ...override };
      const addon = defineAddon({ ...definition, store: "memory" });
      await expect(serve(addon, { env: vars, listener: false })).rejects.toThrow(message);
      const runtime = worker(addon);
      const health = new Request(origin + "/healthz");
      expect((await runtime.fetch(health, vars)).status).toBe(503);
      const developer = {
        ...vars,
        CLOCKIFY_PARENT_ORIGIN: developerOrigin,
        DEVELOPER_MODE: "true",
      };
      expect((await runtime.fetch(health, developer)).status).toBe(200);
    },
  );

  it("names the D1 binding a worker needs", async () => {
    const onError = vi.fn();
    const request = new Request(origin + "/manifest");
    const d1 = worker(defineAddon({ ...definition, store: "d1" }), { onError });
    expect((await d1.fetch(request, env)).status).toBe(503);
    expect((await d1.fetch(request, { ...env, DB: {} })).status).toBe(503);
    expect((await worker(defineAddon(definition), { onError }).fetch(request, env)).status).toBe(
      503,
    );
    expect(onError.mock.calls.map(([error]) => (error as Error).message)).toEqual([
      "Bind a D1 database to DB in wrangler.toml.",
      "The DB binding is not a D1 database. Bind a D1 database to DB in wrangler.toml.",
      "Bind a D1 database to DB in wrangler.toml, or set ALLOW_EPHEMERAL_STORAGE=true to keep data in memory.",
    ]);
  });

  it.each([
    [origin, env, "max-age=31536000"],
    [
      "http://127.0.0.1:8787",
      { CLOCKIFY_PARENT_ORIGIN: parentOrigin, ALLOW_LOCAL_REQUEST_ORIGIN: "true" },
      null,
    ],
  ])(
    "sends HSTS from %s on the 503 of a worker that cannot start",
    async (base, bindings, hsts) => {
      const failed = await worker(defineAddon({ ...definition, store: "d1" })).fetch(
        new Request(base + "/manifest"),
        bindings,
      );
      expect([failed.status, failed.headers.get("strict-transport-security")]).toEqual([503, hsts]);
    },
  );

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
    await expect(serve(addon, { env, listener: false })).rejects.toThrow(
      "Set DATABASE_PATH to a SQLite file, or set ALLOW_EPHEMERAL_STORAGE=true to keep data in memory until the process stops.",
    );
    await expect(serve(addon, { env: {}, listener: false })).rejects.toThrow(
      "Set PUBLIC_BASE_URL to the public HTTPS origin of the add-on, or set ALLOW_LOCAL_REQUEST_ORIGIN=true for local development.",
    );
    await expect(
      serve(defineAddon({ ...definition, store: "postgres" }), { env, listener: false }),
    ).rejects.toThrow(/pool/);
    await expect(
      serve(defineAddon({ ...definition, store: "d1" }), { env, listener: false }),
    ).rejects.toThrow("The node runtime cannot use the d1 store. Use memory, sqlite, postgres.");
    expect(() => worker(defineAddon({ ...definition, store: "sqlite" }))).toThrow(
      "The worker runtime cannot use the sqlite store. Use memory, d1.",
    );
    expect(() => worker(defineAddon({ ...definition, runtime: "node", store: "memory" }))).toThrow(
      "The add-on declares the node runtime but starts on worker. Start it from runtime/node, or change runtime in the definition.",
    );
    await expect(
      serve(defineAddon({ ...definition, store: "sqlite" }), {
        env,
        store: "memory",
        listener: false,
      }),
    ).rejects.toThrow(
      "The add-on declares the sqlite store, but the runtime options select memory. Remove one of them.",
    );
    await expect(
      serve(defineAddon({ ...definition, store: "mysql" as never }), { env, listener: false }),
    ).rejects.toThrow('Set store to "memory", "sqlite", "postgres" or "d1", not mysql.');
    await expect(
      serve(defineAddon({ ...definition, runtime: "deno" as never }), { env, listener: false }),
    ).rejects.toThrow('Set runtime to "node" or "worker", not deno.');
  });
});
