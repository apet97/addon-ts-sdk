import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import {
  component,
  defineAddon,
  hostedSettings,
  httpResponse,
  job,
  webhook,
  type CompiledAddon,
} from "../src/define";
import { worker } from "../src/runtime/worker";
import { DAY, repairable, workspaceOf } from "./failed-webhooks";
import { buildInstalledPayload, generateTestKeys, signTestToken } from "../src/testing";

const root = resolve(__dirname, "..");
const parentOrigin = "https://app.clockify.me";
const developerOrigin = "https://developer.clockify.me";
const origin = "https://demo.example";
const definition = { key: "demo", name: "Demo" };
const env = { CLOCKIFY_PARENT_ORIGIN: parentOrigin, PUBLIC_BASE_URL: origin };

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
  it("sends the calls of ClockifyAddonClient with the fetch of workerd", async () => {
    const bundle = await build({
      stdin: {
        contents: `import { ClockifyAddonClient } from "./src/client";
          export default { async fetch() {
            const client = new ClockifyAddonClient({
              token: "token", backendUrl: "https://api.example/api", maxAttempts: 1,
            });
            return Response.json(await client.getSettings("w1"));
          } };`,
        resolveDir: root,
      },
      format: "esm",
      platform: "browser",
      bundle: true,
      write: false,
    });
    const mf = new Miniflare(
      convertV4MiniflareOptions({
        script: bundle.outputFiles[0].text,
        modules: true,
        compatibilityDate: "2026-08-01",
        outboundService: (request) => Response.json({ asked: new URL(request.url).pathname }),
      }),
    );
    onTestFinished(() => mf.dispose());
    const response = await mf.dispatchFetch(origin);
    expect(await response.json()).toStrictEqual({ asked: "/api/addon/workspaces/w1/settings" });
  });

  it("routes path parameters and bounds local days in real workerd", async () => {
    const bundle = await build({
      stdin: {
        contents: `import { Addon } from "./src/shared/addon";
          import { handleFetchRequest } from "./src/adapters/fetch";
          import { dayWindow } from "./src/define/reports";
          class Router extends Addon {}
          const router = new Router({});
          router.registerHandler("/api/sweeps/:jobId", "GET", (request) => ({
            status: 200,
            body: { jobId: request.params.jobId, day: dayWindow("2026-03-29", undefined, "Europe/Berlin") },
          }));
          export default { fetch: (request) => handleFetchRequest(router, request) };`,
        resolveDir: root,
      },
      format: "esm",
      platform: "browser",
      bundle: true,
      write: false,
    });
    const mf = miniflare(bundle.outputFiles[0].text);
    const response = await mf.dispatchFetch(origin + "/api/sweeps/job%201");
    expect(await response.json()).toStrictEqual({
      jobId: "job 1",
      day: { start: "2026-03-28T23:00:00.000Z", end: "2026-03-29T22:00:00.000Z" },
    });
    expect((await mf.dispatchFetch(origin + "/api/sweeps")).status).toBe(404);
  });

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
    ).toEqual([
      { namespace: "addon:demo" },
      { namespace: "clockify-sdk" },
      { namespace: "clockify-sdk-kit" },
    ]);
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

  it("gives the operator the add-on of a cron run, to run the failed webhooks again", async () => {
    const mf = miniflare();
    const own = repairable("d1");
    const clock = { now: 1_800_000_000_000 };
    const vars = {
      ...env,
      DB: await mf.getD1Database("DB"),
      ADDON_KEY: "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=",
      PUBLIC_BASE_URL: "https://failed.example",
    };
    const app = {} as ReturnType<typeof worker>;
    const first = await workspaceOf(own, "0000000000000000000000a1", (request) =>
      app.fetch(request, vars),
    );
    onTestFinished(() => first.emulator.close());
    Object.assign(
      app,
      worker(own.addon, {
        publicKey: first.emulator.publicKeyPem,
        now: () => clock.now,
        onError: () => undefined,
      }),
    );
    await first.install();
    expect(await first.send("late")).toBe(500);
    own.state.broken = false;
    clock.now += 4 * DAY;

    const tasks: Promise<unknown>[] = [];
    const ctx = { waitUntil: (task: Promise<unknown>) => void tasks.push(task) };
    // The lines that the deployment guide gives.
    const temporary = {
      async scheduled(event: { scheduledTime?: number }, bindings: object, context: typeof ctx) {
        await app.scheduled(event, bindings, context);
        const instance = await app.instance(bindings);
        const waitUntil = (task: Promise<unknown>) => context.waitUntil(task);
        await instance.replayWebhooks(first.ids, { waitUntil });
      },
    };
    await temporary.scheduled({ scheduledTime: clock.now }, vars, ctx);
    await Promise.all(tasks);
    expect(own.state).toMatchObject({
      seen: ["0000000000000000000000a1 late"],
      ran: ["0000000000000000000000a1"],
    });
    expect(await (await app.instance(vars)).failedWebhooks(first.ids)).toEqual([]);
  });

  it("delivers an alert that onError sends with waitUntil, after a page and after a scheduled job", async () => {
    const { manifest } = await defineAddon({
      ...definition,
      baseUrl: origin,
      store: "d1",
      components: { home: component.sidebar({ label: "Home", handler: () => "ok" }) },
    }).compile();
    const emulator = emulateAddon({
      manifest,
      async handler(request) {
        const body = request.body ? await request.text() : undefined;
        const { method, url } = request;
        const headers = Object.fromEntries(request.headers);
        const answer = await mf.dispatchFetch(url, { method, headers, body });
        return new Response(answer.status === 204 ? null : await answer.text(), {
          status: answer.status,
        });
      },
    });
    onTestFinished(() => emulator.close());
    const bundle = await build({
      stdin: {
        contents: `import { env, waitUntil } from "cloudflare:workers";
          import { formatAddonError } from "./src/index.ts";
          import { component, defineAddon, job } from "./src/define/index.ts";
          import { worker } from "./src/runtime/worker.ts";
          const app = defineAddon({
            key: "demo", name: "Demo", store: "d1",
            components: { home: component.sidebar({ label: "Home", handler() { throw new Error("Page down"); } }) },
            jobs: { nightly: job({ every: "day", run() { throw new Error("Job down"); } }) },
          });
          async function alert(error, context) {
            const line = formatAddonError(error, context);
            console.error(line);
            await fetch(env.ALERT_URL, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ text: line }),
              signal: AbortSignal.timeout(10_000),
            });
          }
          export default worker(app, {
            publicKey: ${JSON.stringify(emulator.publicKeyPem)},
            onError: (error, context) => waitUntil(alert(error, context)),
          });`,
        resolveDir: root,
      },
      external: ["cloudflare:workers"],
      format: "esm",
      platform: "browser",
      bundle: true,
      write: false,
    });
    const alerts: string[] = [];
    const mf: Miniflare = new Miniflare(
      convertV4MiniflareOptions({
        script: bundle.outputFiles[0].text,
        modules: true,
        compatibilityDate: "2026-08-01",
        d1Databases: { DB: "alerts" },
        bindings: {
          ...env,
          ADDON_KEY: "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=",
          ALERT_URL: "https://chat.example/hook",
        },
        async outboundService(request) {
          await new Promise((resolve) => setTimeout(resolve, 500));
          alerts.push(((await request.json()) as { text: string }).text);
          return new Response("ok");
        },
      }),
    );
    onTestFinished(() => mf.dispose());
    expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
    expect((await emulator.sendComponent("/components/home")).status).toBe(500);
    await vi.waitFor(() => expect(alerts).toHaveLength(1), 5000);
    await (await mf.getWorker()).scheduled({ scheduledTime: new Date(), cron: "* * * * *" });
    await vi.waitFor(() => expect(alerts).toHaveLength(2), 5000);
    expect(alerts).toEqual([
      expect.stringMatching(/router GET \/components\/home: Page down$/),
      expect.stringMatching(/job nightly in workspace \w+: Job down$/),
    ]);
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
        return httpResponse({ status: admitted.status === "started" ? 202 : 409 });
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

  it("goes on after the client of the first request left during the start-up", async () => {
    const bundle = await build({
      stdin: {
        contents: `import { defineAddon } from "./src/define/index.ts";
          import { worker } from "./src/runtime/worker.ts";
          const app = defineAddon({ key: "demo", name: "Demo", store: "memory" });
          const instantiate = async (options) => {
            await new Promise((resolve) => setTimeout(resolve, 300));
            return app.instantiate(options);
          };
          export default worker({ ...app, instantiate });`,
        resolveDir: root,
      },
      format: "esm",
      platform: "browser",
      bundle: true,
      write: false,
    });
    const common = { modules: true, compatibilityDate: "2026-08-01" };
    const mf = new Miniflare(
      convertV4MiniflareOptions({
        workers: [
          {
            ...common,
            name: "front",
            serviceBindings: { APP: "app" },
            // Cloudflare ends a request whose client left, as this abort does.
            script: `export default { async fetch(request, env) {
              const leave = new URL(request.url).searchParams.has("leave");
              const signal = leave ? AbortSignal.timeout(100) : undefined;
              return env.APP.fetch("${origin}/healthz", { signal }).catch(() => new Response("left"));
            } }`,
          },
          {
            ...common,
            name: "app",
            script: bundle.outputFiles[0].text,
            bindings: { ...env, ALLOW_EPHEMERAL_STORAGE: "true" },
          },
        ],
      }),
    );
    onTestFinished(() => mf.dispose());
    expect(await (await mf.dispatchFetch(`${origin}/?leave`)).text()).toBe("left");
    for (let request = 0; request < 2; request++)
      expect((await mf.dispatchFetch(origin)).status).toBe(200);
  });

  it("bundles the full add-on without Node imports and serves a signed lifecycle and page inside workerd", async () => {
    const app = defineAddon({
      ...definition,
      components: {
        page: component.sidebar({ uses: ["workspaces.get"], handler: () => "ok" }),
      },
      settings: hostedSettings({ handler: () => "ok" }),
      webhooks: [webhook({ events: "NEW_TAG", handler: () => "ok" })],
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
