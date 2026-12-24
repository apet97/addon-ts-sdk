import { policy } from "../src/generated/behavior-policy";
import { describe, expect, expectTypeOf, it, onTestFinished, vi } from "vitest";
import { ADDON_SCOPE_OPERATIONS as operations } from "@apet97/clockify115-sdk/addon-scopes";
import { decodeWebhookPayload } from "@apet97/clockify115-sdk/webhook-codecs";
import {
  CLOCKIFY_WEBHOOK_EVENT_NAMES,
  type WebhookEventOf,
} from "@apet97/clockify115-sdk/webhook-events";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { createExpressAddonHandler } from "../src/adapters/express";
import { createClockifyAesGcmTokenCodec } from "../src/clockify/clockify-installation-store";
import { ClockifySignatureParser } from "../src/clockify/clockify-signature-parser";
import { BridgeGuardError } from "../src/clockify115";
import {
  action,
  AddonDefinitionError,
  checkbox,
  component,
  defineAddon,
  dropdown,
  dropdownMultiple,
  group,
  header,
  hostedSettings,
  httpResponse,
  job,
  json,
  link,
  LINK_HEADER,
  linkPage,
  managedSettings,
  number,
  tab,
  text,
  userDropdown,
  userDropdownMultiple,
  view,
  webhook,
  type AddonJobContext,
  type AddonJobs,
  type CompiledAddon,
  type RuntimeEnv,
  type SettingsValues,
} from "../src/define";
import { MAX_RECONCILE_PASSES, reconcile } from "../src/define/webhooks";
import { createJobStore, defineJobStates, job as preset, STANDARD_JOB_STATES } from "../src/jobs";
import { CLOCKIFY_JOB_MIGRATIONS } from "../src/jobs/schema";
import { CLOCKIFY_JOBS_NAMESPACE, migrate } from "../src/stores/sql";
import {
  createClockifyStores,
  createSqliteDatabase,
  defineInstallationTable,
  sql,
} from "../src/stores/sqlite";
import {
  buildInstalledPayload,
  createTestComponentRequest,
  createTestLifecycleRequest,
  createTestWebhookRequest,
  generateTestKeys,
  signTestToken,
} from "../src/testing";
import { callAction, callView, defineComponent } from "../src/ui/component";

const base = { key: "entry-audit", name: "Entry audit", baseUrl: "https://audit.example" };
const parentOrigin = "https://app.clockify.me";
const handler = () => httpResponse({ status: 204 });

function sqlite() {
  const db = createSqliteDatabase(":memory:");
  onTestFinished(() => db.close());
  return db;
}

async function emulate(
  addon: CompiledAddon,
  options: RuntimeEnv = {},
  role: "owner" | "member" = "owner",
) {
  const { manifest } = await addon.compile();
  let viewer = "";
  const emulator = emulateAddon({
    manifest,
    role,
    handler: (request) => {
      viewer = new URL(request.url).searchParams.get("auth_token") ?? viewer;
      return addon.fetchHandler(request);
    },
  });
  const app = await addon.ready({
    parentOrigin,
    publicKey: emulator.publicKeyPem,
    fetch: emulator.fetch,
    ...options,
  });
  onTestFinished(async () => {
    await app.shutdown();
    await emulator.close();
  });
  const ids = { workspaceId: emulator.workspaceId, addonId: emulator.addonId };
  const send = (
    path: string,
    method = "POST",
    origin: string | undefined = base.baseUrl,
    token = viewer,
  ) =>
    app.fetchHandler(
      new Request(base.baseUrl + path, {
        method,
        headers: {
          "content-type": "application/json",
          ...(origin && { origin }),
          ...(token && { "X-Addon-Token": token }),
        },
        ...(method === "POST" && { body: JSON.stringify({ active: true }) }),
      }),
    );
  return {
    app,
    emulator,
    ids,
    send,
    get viewer() {
      return viewer;
    },
  };
}

describe("declarations", () => {
  it("serves an SVG icon that each component without its own icon uses", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>';
    const addon = defineAddon({
      ...base,
      iconPath: "/icon.svg",
      assets: { "/icon.svg": { type: "svg", body: svg } },
      components: { audit: component.sidebar({ handler }) },
    });
    const { manifest } = await addon.compile();
    expect(manifest.components?.map((row) => row.iconPath)).toEqual(["/icon.svg"]);
    const app = await addon.instantiate({ parentOrigin });
    const icon = await app.fetchHandler(new Request(base.baseUrl + "/icon.svg"));
    expect(icon.headers.get("content-type")).toBe("image/svg+xml");
    expect(icon.headers.get("x-content-type-options")).toBe("nosniff");
    expect(icon.headers.get("content-security-policy")).toContain("sandbox");
    expect(await icon.text()).toBe(svg);
  });

  it("compiles each component type, including a default widget label and icon, from one immutable definition", async () => {
    const options = { layout: { columns: 2 } };
    const components = {
      audit: component.sidebar({
        label: "Review",
        accessLevel: "ADMINS",
        options,
        iconPath: "/icon",
        handler,
      }),
      widget: component.widget({ width: 40, height: 30, handler }),
      timeoff: component.timeoffTab({ handler }),
      schedule: component.scheduleTab({ handler }),
      approvals: component.approvalsTab({ handler }),
      reports: component.reportsTab({ handler }),
      activity: component.activityTab({ handler }),
      team: component.teamTab({ handler }),
      projects: component.projectsTab({ handler }),
      invoice: component.invoicesAction({ handler }),
      entries: component.timeentriesAction({ handler }),
    };
    const addon = defineAddon({
      ...base,
      components,
      description: "Review time",
      iconPath: "/logo",
    });
    options.layout.columns = 3;
    expect(Object.isFrozen(addon.definition.components)).toBe(true);
    const { manifest } = await addon.compile();
    expect(manifest).toMatchObject({
      ...base,
      schemaVersion: "1.6",
      minimalSubscriptionPlan: "FREE",
      description: "Review time",
      iconPath: "/logo",
      scopes: [],
    });
    expect(manifest.components?.map((row) => row.type)).toEqual([
      "sidebar",
      "widget",
      "timeoff.tab",
      "schedule.tab",
      "approvals.tab",
      "reports.tab",
      "activity.tab",
      "team.tab",
      "projects.tab",
      "invoices.action",
      "timeentries.action.uiblocks",
    ]);
    expect(manifest.components?.[0]).toEqual({
      type: "sidebar",
      path: "/components/audit",
      label: "Review",
      accessLevel: "ADMINS",
      options: { layout: { columns: 2 } },
      iconPath: "/icon",
    });
    expect(manifest.components?.[1]).toEqual({
      type: "widget",
      path: "/components/widget",
      label: base.name,
      accessLevel: "EVERYONE",
      width: 40,
      height: 30,
      iconPath: "/logo",
    });
    expect(manifest.components?.map((row) => row.iconPath)).toEqual([
      "/icon",
      ...Array<string>(10).fill("/logo"),
    ]);
    expect(Object.isFrozen(manifest.components)).toBe(true);
    const app = await addon.instantiate({ parentOrigin });
    expect(app.getRegisteredRequests()).toHaveLength(17);
    expect(await (await app.fetchHandler(new Request(base.baseUrl + "/manifest"))).json()).toEqual(
      manifest,
    );
  });

  it("shares startup by environment and lets a prepared handler follow ready()", async () => {
    const addon = defineAddon(base);
    const handle = addon.fetchHandler();
    const left = { parentOrigin, publicOrigin: "https://left.example" };
    const right = { parentOrigin, publicOrigin: "https://right.example" };
    const a = addon.ready(left);
    expect(addon.ready(left)).toBe(a);
    expect(addon.ready()).toBe(a);
    expect(await addon.instantiate(left)).not.toBe(await a);
    const rightHandler = addon.fetchHandler(right);
    const manifest = async (fn: typeof handle) =>
      (await (await fn(new Request(base.baseUrl + "/manifest"))).json()).baseUrl;
    expect(await manifest(handle)).toBe(left.publicOrigin);
    expect(await manifest(rightHandler)).toBe(right.publicOrigin);
    expect(await manifest(handle)).toBe(left.publicOrigin);
    await addon.ready(right);
    expect(await manifest(handle)).toBe(right.publicOrigin);
    expect(addon.ready(left)).toBe(a);
    const config = { parentOrigin, publicOrigin: "https://bad.example/not-an-origin" };
    const failed = addon.ready(config);
    await expect(failed).rejects.toThrow();
    expect(await manifest(handle)).toBe(left.publicOrigin);
    expect(addon.ready()).toBe(a);
    config.publicOrigin = base.baseUrl;
    expect((await addon.ready(config)).manifest.baseUrl).toBe(base.baseUrl);
  });

  it("falls back to a pending cold start when a later environment is invalid", async () => {
    const addon = defineAddon(base);
    const db = sqlite();
    const entered = latch(),
      resume = latch();
    const execute = db.withMigrationLock!;
    vi.spyOn(db, "withMigrationLock").mockImplementationOnce(async (...args) => {
      entered.release();
      await resume.ready;
      return execute(...args);
    });
    const slow = addon.ready({ db, parentOrigin, publicOrigin: "https://cold.example" });
    await entered.ready;
    try {
      await expect(addon.ready({})).rejects.toThrow(/parentOrigin/);
      const fallback = addon.ready();
      expect(fallback).toBe(slow);
      const request = addon.fetchHandler(new Request(base.baseUrl + "/manifest"));
      resume.release();
      expect(await (await request).json()).toMatchObject({ baseUrl: "https://cold.example" });
      expect(addon.ready()).toBe(slow);
    } finally {
      resume.release();
      await (await slow).shutdown();
    }
  });

  it("keeps the last successful selection through slow startup and a shared jobs drain", async () => {
    const addon = defineAddon(base);
    const first = await addon.ready({ parentOrigin });
    const db = sqlite();
    const entered = latch(),
      resume = latch();
    const execute = db.withMigrationLock!;
    vi.spyOn(db, "withMigrationLock").mockImplementation(async (...args) => {
      entered.release();
      await resume.ready;
      return execute(...args);
    });
    const pending = addon.ready({ db, parentOrigin });
    await entered.ready;
    expect(await addon.ready()).toBe(first);
    const latest = await addon.ready({ parentOrigin, publicOrigin: "https://latest.example" });
    resume.release();
    await (await pending).shutdown();
    expect(await addon.ready()).toBe(latest);
    const stop = latest.jobs.shutdown();
    expect(latest.shutdown()).toBe(stop);
    const request = (path: string) => addon.fetchHandler(new Request(base.baseUrl + path));
    for (const path of ["/healthz", "/manifest"]) expect((await request(path)).status).toBe(503);
    await stop;
    await first.shutdown();
  });

  it("sends HSTS for one year on every response from an HTTPS origin only", async () => {
    const secure = await defineAddon(base).instantiate({ parentOrigin });
    const local = await defineAddon(base).instantiate({
      parentOrigin,
      publicOrigin: "http://127.0.0.1:8080",
    });
    for (const path of ["/manifest", "/missing", "/lifecycle/installed"]) {
      const response = await secure.fetchHandler(new Request(base.baseUrl + path));
      expect(response.headers.get("strict-transport-security")).toBe("max-age=31536000");
      const plain = await local.fetchHandler(new Request("http://127.0.0.1:8080" + path));
      expect(plain.headers.has("strict-transport-security")).toBe(false);
    }
    await secure.shutdown();
    await local.shutdown();
  });

  it.each([
    [base.baseUrl, "max-age=31536000"],
    ["http://127.0.0.1:8080", null],
  ])(
    "sends HSTS from %s as %s on the 413, 400 and 500 that the Fetch adapter makes itself",
    async (publicOrigin, hsts) => {
      const onError = vi.fn();
      const app = await defineAddon(base).instantiate({
        parentOrigin,
        publicOrigin,
        maxBodyBytes: 4,
        onError,
      });
      onTestFinished(() => app.shutdown());
      const send = (path: string, init?: RequestInit) =>
        app.fetchHandler(new Request(publicOrigin + path, init));
      const replies = [
        await send("/manifest", { method: "POST", body: "12345" }),
        await send("/manifest", {
          method: "POST",
          headers: { "content-length": "invalid" },
          body: "{}",
        }),
        await send("//manifest"),
      ];
      vi.spyOn(app, "handle").mockResolvedValueOnce({ body: new Map() });
      replies.push(await send("/manifest"));
      expect(replies.map(({ status }) => status)).toEqual([413, 400, 400, 500]);
      expect(replies.map(({ headers }) => headers.get("strict-transport-security"))).toEqual([
        hsts,
        hsts,
        hsts,
        hsts,
      ]);
      expect(onError.mock.calls.map(([, { source }]) => source)).toEqual(["fetch-adapter"]);
    },
  );

  it.each([
    [base.baseUrl, "max-age=31536000"],
    ["http://127.0.0.1:8080", undefined],
  ])(
    "sends HSTS from %s as %s on the 400 and 500 of the Express adapter and before next(error)",
    async (publicOrigin, hsts) => {
      const app = await defineAddon(base).instantiate({ parentOrigin, publicOrigin });
      onTestFinished(() => app.shutdown());
      const send = async (url: string, handOff = false) => {
        const res = {
          status: vi.fn().mockReturnThis(),
          set: vi.fn().mockReturnThis(),
          json: vi.fn(),
          send: vi.fn().mockReturnThis(),
          end: vi.fn(),
        };
        const next = () => res.status(503).end();
        await createExpressAddonHandler(app)(
          { method: "GET", url, headers: {} },
          res,
          handOff ? next : undefined,
        );
        const headers = Object.assign({}, ...res.set.mock.calls.map(([values]) => values));
        return [res.status.mock.calls[0][0], headers["strict-transport-security"]];
      };
      const invalid = await send("//manifest");
      vi.spyOn(app, "handle").mockRejectedValue(new Error("handle failed"));
      expect([invalid, await send("/manifest"), await send("/manifest", true)]).toEqual([
        [400, hsts],
        [500, hsts],
        [503, hsts],
      ]);
    },
  );

  it("requires a parent for all signed lifecycle routes before any migration", async () => {
    const db = sqlite();
    const atomic = vi.spyOn(db, "atomic");
    for (const parentOrigin of [undefined, "", " ", "*", "https://app.clockify.me/"]) {
      for (const actions of [undefined, { load: action({ uses: ["workspaces.get"], handler }) }]) {
        const addon = defineAddon({ ...base, actions });
        await expect(addon.instantiate({ parentOrigin, db })).rejects.toThrow(/parentOrigin/);
      }
    }
    const start = (parentOrigin: string) => defineAddon(base).instantiate({ parentOrigin, db });
    await expect(start("https://app.clockify.me/workspaces?tab=1")).rejects.toThrow(
      /parentOrigin or CLOCKIFY_PARENT_ORIGIN to https:\/\/app\.clockify\.me, .*Did you mean https:\/\/app\.clockify\.me\?$/,
    );
    await expect(start("http://app.clockify.me")).rejects.toThrow(
      /^Set parentOrigin or CLOCKIFY_PARENT_ORIGIN .+ URL must use HTTPS/,
    );
    expect(atomic).not.toHaveBeenCalled();
  });

  it("reports an installation signed for services outside the parent origin", async () => {
    const onError = vi.fn();
    const { emulator } = await emulate(defineAddon(base), {
      parentOrigin: "https://developer.clockify.me",
      developer: true,
      onError,
    });
    expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(401);
    expect(onError.mock.calls).toEqual([
      [
        expect.objectContaining({
          message:
            "The request was signed for https://api.clockify.me/api, outside parent origin https://developer.clockify.me in developer mode. Match the parent origin and developer mode to the Clockify environment.",
          cause: expect.objectContaining({
            message: "Check the Clockify developer workspace and origins.",
          }),
        }),
        {
          source: "router",
          request: { method: "POST", path: "/lifecycle/installed", headers: {} },
        },
      ],
    ]);
  });

  it("names the manifest field that the Marketplace rules reject", async () => {
    const rejected = defineAddon({ ...base, key: "k" }).compile();
    await expect(rejected).rejects.toThrow(AddonDefinitionError);
    await expect(rejected).rejects.toThrow(
      "Invalid Clockify manifest: /key must NOT have fewer than 2 characters",
    );
    await expect(rejected).rejects.toMatchObject({ cause: { issues: [{ instancePath: "/key" }] } });
  });

  it("names the webhook declaration that a definition error comes from", async () => {
    const listener = webhook({ events: "NEW_TIME_ENTRY", handler });
    const compile = (webhooks: object) =>
      defineAddon({ ...base, webhooks: webhooks as never }).compile();
    await expect(compile({ audit: { ...listener, mode: "twice" } })).rejects.toThrow(
      "webhooks.audit has mode twice. Use once or reconcile.",
    );
    await expect(compile([{ ...listener, events: [] }])).rejects.toThrow(
      "webhooks[0] needs events. Give one event name or a list of them.",
    );
    await expect(compile({ audit: { ...listener, handler: undefined } })).rejects.toThrow(
      "webhooks.audit has no handler. Add a handler function.",
    );
    await expect(compile({ audit: { ...listener, mode: "once" } })).rejects.toThrow(
      "webhooks.audit needs a key function for mode once.",
    );
    await expect(
      compile({ audit: { ...listener, key: () => "k", coalesceKey: () => "k" } }),
    ).rejects.toThrow("webhooks.audit has coalesceKey and a key. Remove one of them.");
  });

  it("rejects non-JSON values and cycles before a manifest can be served", async () => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    for (const value of [
      0n,
      NaN,
      Infinity,
      -Infinity,
      new Date(),
      new Map(),
      undefined,
      Symbol(),
      () => null,
      cycle,
      Array(1),
    ]) {
      const addon = defineAddon({
        ...base,
        components: { panel: component.widget({ handler, options: { nested: [value as never] } }) },
      });
      await expect(addon.compile()).rejects.toThrow(/manifest JSON/);
      expect(() => addon.compile({ operations })).toThrow(AddonDefinitionError);
    }
    const shared = { count: 0 };
    const { manifest } = await defineAddon({
      ...base,
      components: { panel: component.widget({ handler, options: { a: shared, b: shared } }) },
    }).compile();
    expect(JSON.parse(JSON.stringify(manifest))).toEqual(manifest);
  });

  it("routes separate signed webhook declarations by path and event", async () => {
    const path = "/hooks/time";
    const first = webhook({
      path,
      events: "NEW_TIME_ENTRY",
      handler: ({ event }) => json({ event }),
    });
    const second = webhook({
      path,
      events: "TIMER_STOPPED",
      handler: ({ event }) => json({ event }),
    });
    const addon = defineAddon({ ...base, webhooks: [first, second] });
    const { app, emulator, ids } = await emulate(addon);
    expect(app.getRegisteredRequests().filter((row) => row.path === path)).toHaveLength(1);
    expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
    for (const event of ["NEW_TIME_ENTRY", "TIMER_STOPPED"] as const)
      expect(await (await emulator.sendWebhook(event, entry(ids.workspaceId))).json()).toEqual({
        event,
      });
    await expect(defineAddon({ ...base, webhooks: [first, first] }).compile()).rejects.toThrow(
      /Duplicate webhook/,
    );
    await expect(
      defineAddon({
        ...base,
        actions: { time: action({ path, handler }) },
        webhooks: [first],
      }).compile(),
    ).rejects.toThrow(/Duplicate route/);
  });

  it("rejects invalid untyped policy and route inputs before registration", async () => {
    for (const uses of [["absent.operation"], "workspaces.get", null, [3]]) {
      const invalid = defineAddon({
        ...base,
        views: [view({ handler, path: "/list", uses: uses as never })],
      });
      await expect(invalid.compile()).rejects.toThrow(AddonDefinitionError);
    }
    const invalid = defineAddon({
      ...base,
      actions: { save: action({ handler, accessLevel: "ADMIN" as never }) },
    });
    await expect(invalid.compile()).rejects.toThrow(/access level/);
    for (const extra of [
      { onInstalled: {} },
      { onDeleted: {} },
      { jobs: { broken: {} } },
      { jobs: { broken: { concurrency: "unknown", run: handler } } },
      { runtime: "node", store: "d1" },
      { runtime: "worker", store: "postgres" },
    ]) {
      await expect(defineAddon({ ...base, ...extra } as never).compile()).rejects.toThrow(
        AddonDefinitionError,
      );
    }
    const event = { events: "NEW_TAG", handler } as const;
    for (const spec of [
      { ...event, mode: "unexpected" },
      { ...event, coalesceKey: "unique" },
      { events: "NEW_TAG" },
    ]) {
      await expect(defineAddon({ ...base, webhooks: [spec as never] }).compile()).rejects.toThrow(
        AddonDefinitionError,
      );
    }
    await expect(
      defineAddon({ ...base, views: { page: { path: "/page" } as never } }).compile(),
    ).rejects.toThrow(/Missing handler/);
    await expect(
      defineAddon({
        ...base,
        jobs: { invalid: job({ states: STANDARD_JOB_STATES, kind: "missing", run: handler }) },
      }).compile(),
    ).rejects.toThrow(/Unknown job kind/);
  });

  it("rejects conflicting webhook selectors before binding", async () => {
    const key = () => "tag";
    for (const mode of ["once", "reconcile", undefined]) {
      const spec = { events: "NEW_TAG", handler, mode, key, coalesceKey: key };
      await expect(defineAddon({ ...base, webhooks: [spec as never] }).compile()).rejects.toThrow(
        /coalesceKey/,
      );
    }
  });

  it.each(["oneOpenPerWorkspace", "initial", "open", "moves"] as const)(
    "rejects %s on a job wrapper or preset",
    async (field) => {
      const value = field === "oneOpenPerWorkspace" ? { job: "sync" } : STANDARD_JOB_STATES[field];
      const spec = { id: "sync", run: handler, [field]: value };
      expect(() => preset(spec)).toThrow(field);
      for (const wrapped of [spec, { ...spec, states: STANDARD_JOB_STATES }]) {
        await expect(defineAddon({ ...base, jobs: { sync: wrapped } }).compile()).rejects.toThrow(
          field,
        );
      }
    },
  );

  it("checks widened job and preset IDs at compilation", async () => {
    for (const sync of [
      job<never, Record<never, never>>({ id: "sync", run: handler }),
      preset<void>({ id: "sync", run() {} }),
    ]) {
      await expect(defineAddon({ ...base, jobs: { sync } }).compile()).resolves.toBeDefined();
      await expect(defineAddon({ ...base, jobs: { other: sync } }).compile()).rejects.toThrow(
        /match its name other/,
      );
    }
  });

  it("rejects conflicting job slot declarations and accepts matching limits", async () => {
    const run = () => true;
    const named = { job: "sync" };
    for (const [concurrency, expected] of [
      ["parallel", false],
      ["one-per-workspace", true],
      ["one-per-job", named],
    ] as const) {
      for (const oneOpenPerWorkspace of [false, true, named, { job: "other" }, ["run"]]) {
        const states = { ...STANDARD_JOB_STATES, oneOpenPerWorkspace };
        for (const spec of [
          { states, concurrency, run },
          { ...states, concurrency },
        ]) {
          const plan = defineAddon({ ...base, jobs: { sync: spec as never } }).compile();
          if (oneOpenPerWorkspace === expected) {
            await expect(plan).resolves.toBeDefined();
          } else {
            await expect(plan).rejects.toThrow(/oneOpenPerWorkspace/);
          }
        }
      }
    }
  });

  it("blocks undeclared operations even when a handler declares none", async () => {
    const addon = defineAddon({
      ...base,
      onStatusChanged(ctx) {
        expect(ctx.clockify.workspaceId).toBe(ctx.workspaceId);
        expect(JSON.stringify(ctx.clockify)).toBe(JSON.stringify({ workspaceId: ctx.workspaceId }));
        // @ts-expect-error An empty uses list grants no workspace methods.
        expect(() => ctx.clockify.users.getCurrentUser()).toThrow(BridgeGuardError);
      },
    });
    const { emulator } = await emulate(addon);
    expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
    expect((await emulator.sendLifecycle("STATUS_CHANGED", { status: "ACTIVE" })).status).toBe(204);
  });

  it.each(["1.2", "1.3", "1.4", "1.5", "1.5.1", "1.6"] as const)(
    "honors the selected %s schema",
    async (schemaVersion) => {
      const addon = defineAddon({ ...base, schemaVersion, minimalSubscriptionPlan: "ENTERPRISE" });
      expect((await addon.compile()).manifest).toMatchObject({
        schemaVersion,
        minimalSubscriptionPlan: "ENTERPRISE",
      });
    },
  );

  it("rejects dimensions on other surfaces, bad sizes and invalid routes", async () => {
    // @ts-expect-error Only a widget accepts width.
    expect(() => component.sidebar({ width: 12, handler })).toThrow(/width/);
    // @ts-expect-error Only a widget accepts height.
    expect(() => component.activityTab({ height: 5, handler })).toThrow(/height/);
    expect(() => component.widget({ height: 2.5, handler })).toThrow(/integer/);
    const sidebar = component.sidebar({ handler });
    const raw = defineAddon({
      ...base,
      // @ts-expect-error The compiler checks raw descriptors, too.
      components: { invalid: { ...sidebar, height: 1 } },
    });
    await expect(raw.compile()).rejects.toThrow(/height/);
    await expect(
      defineAddon({ ...base, components: { a: sidebar, b: sidebar } }).compile(),
    ).rejects.toThrow(/one sidebar/);
    await expect(
      defineAddon({
        ...base,
        components: [component.widget({ path: "/manifest", handler })],
      }).compile(),
    ).rejects.toThrow(/Duplicate route/);
    await expect(
      defineAddon({ ...base, actions: [action({ path: "/a/../b", handler })] }).compile(),
    ).rejects.toThrow(/Invalid route/);
    await expect(
      defineAddon({
        ...base,
        schemaVersion: "1.2",
        components: [component.invoicesAction({ handler })],
      }).compile(),
    ).rejects.toThrow(AddonDefinitionError);
  });

  it("checks every webhook name against the schema and counts subscriptions after expansion", async () => {
    expect(CLOCKIFY_WEBHOOK_EVENT_NAMES).toHaveLength(51);
    for (let i = 0; i < 51; i += 20) {
      const events = CLOCKIFY_WEBHOOK_EVENT_NAMES.slice(i, i + 20);
      const addon = defineAddon({ ...base, webhooks: [webhook({ events, handler })] });
      const { manifest } = await addon.compile();
      expect(manifest.webhooks?.map((item) => item.event)).toEqual(events);
    }
    const tooMany = webhook({ events: CLOCKIFY_WEBHOOK_EVENT_NAMES.slice(0, 21), handler });
    await expect(defineAddon({ ...base, webhooks: [tooMany] }).compile()).rejects.toThrow(
      /20 webhook/,
    );
    const repeated = webhook({ events: ["NEW_TAG", "NEW_TAG"], handler });
    await expect(defineAddon({ ...base, webhooks: [repeated] }).compile()).rejects.toThrow(
      "webhooks[0] lists NEW_TAG twice. Remove one of them.",
    );
    // @ts-expect-error A once handler must supply a business key.
    const invalid = webhook({ events: "NEW_TAG", mode: "once", handler });
    await expect(defineAddon({ ...base, webhooks: [invalid] }).compile()).rejects.toThrow(
      /key function/,
    );
  });

  it("derives sorted scopes from all declarations with synchronous or lazy policy resolution", async () => {
    const input = {
      ...base,
      components: {
        main: component.sidebar({
          uses: ["users.list"],
          handler,
          actions: { save: action({ uses: ["tags.create"], handler }) },
        }),
      },
      settings: hostedSettings({ uses: ["workspaces.get"], handler }),
      actions: { action: action({ uses: ["timeEntries.listForUser"], handler }) },
      views: { data: view({ uses: ["workspaces.get"], handler }) },
      webhooks: { listener: webhook({ events: "NEW_PROJECT", uses: ["projects.list"], handler }) },
      jobs: {
        audit: preset({
          id: "audit",
          uses: ["tags.list"],
          run() {
            return 1;
          },
        }),
      },
    };
    const expected = [
      "PROJECT_READ",
      "TAG_READ",
      "TAG_WRITE",
      "TIME_ENTRY_READ",
      "USER_READ",
      "WORKSPACE_READ",
    ] as const;
    expect((await defineAddon(input).compile()).manifest.scopes).toEqual(expected);
    expect(
      defineAddon({ ...input, scopes: [...expected].reverse() }).compile({ operations }).manifest
        .scopes,
    ).toEqual(expected);
    expect(() =>
      defineAddon({ ...input, scopes: ["INVOICE_READ"] }).compile({ operations }),
    ).toThrow(/Missing scopes.*PROJECT_READ.*projects.list.*Unused scopes.*INVOICE_READ/);
    await expect(defineAddon({ ...base, scopes: ["TAG_READ"] }).compile()).rejects.toThrow(
      /Unused scopes.*TAG_READ/,
    );
    await expect(
      defineAddon({ ...input, scopes: [...expected, "USER_READ"] }).compile(),
    ).rejects.toThrow(/Duplicate/);
  });

  it("refuses unreachable and unaccepted operations, and never invents a scope for an opt-in", async () => {
    // @ts-expect-error This operation is unreachable with an add-on credential.
    const unreachable = action({ uses: ["webhooks.create"], handler });
    const refused = defineAddon({
      ...base,
      // @ts-expect-error A rejected operation cannot be registered.
      actions: { save: unreachable },
    });
    await expect(refused.compile()).rejects.toThrow(/webhooks.create.*unreachable/);
    const experimental = action({ uses: ["sharedReports.view"], handler });
    // @ts-expect-error An experimental operation must be accepted by this add-on.
    const unaccepted = defineAddon({ ...base, actions: { read: experimental } });
    await expect(unaccepted.compile()).rejects.toThrow(/sharedReports.view.*unverified/);
    const accepted = defineAddon({
      ...base,
      acceptUnverifiedOperations: ["sharedReports.view"],
      actions: { read: experimental },
    });
    expect((await accepted.compile()).manifest.scopes).toEqual([]);
    expect(() => accepted.compile({ operations: [] })).toThrow(/sharedReports.view/);
  });
});

const settings = managedSettings({
  tabs: {
    display: tab({
      name: "Display",
      header: header("Pick a display"),
      settings: {
        title: text({
          name: "Title",
          value: "Hello",
          placeholder: "Title",
          accessLevel: "EVERYONE",
        }),
        days: number({ name: "Days", value: 7, required: true }),
        show: checkbox({ name: "Show", value: false }),
        help: link({ name: "Help", value: "https://example.org", copyable: true, readOnly: true }),
      },
      groups: {
        group: group({
          title: "Audience",
          header: "Audience settings",
          description: "Choose viewers",
          settings: [
            dropdown({ id: "mode", name: "Mode", value: "week", allowedValues: ["week", "month"] }),
            dropdownMultiple({
              id: "fields",
              name: "Fields",
              value: ["time"],
              allowedValues: ["time", "name"],
            }),
            userDropdown({ id: "user", name: "User", value: "user1" }),
            userDropdownMultiple({ id: "users", name: "Users", value: ["user2"] }),
          ],
        }),
      },
    }),
  },
});

type Values = {
  title: string;
  days: number;
  show: boolean;
  help: string;
  mode: string;
  fields: string[];
  user: string;
  users: string[];
};
const defaults = {
  title: "Hello",
  days: 7,
  show: false,
  help: "https://example.org",
  mode: "week",
  fields: ["time"],
  user: "user1",
  users: ["user2"],
};
const entry = (workspaceId: string) => ({
  workspaceId,
  id: "abc",
  userId: "userA",
  description: "Complete a report",
  billable: true,
  tagIds: ["tagA"],
  projectId: "projectA",
  taskId: null,
  timeInterval: { start: "2026-01-01T00:00:00Z", end: null, duration: null },
});

describe("signed lifecycle", { timeout: 20000 }, () => {
  it("infers all field IDs and values, persists updates, enforces status, and cascades deletion", async () => {
    expectTypeOf<SettingsValues<typeof settings>>().toEqualTypeOf<Values>();
    const db = sqlite();
    const codec = createClockifyAesGcmTokenCodec(
      await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
        "encrypt",
        "decrypt",
      ]),
    );
    const hooks: string[] = [];
    const observed: Values[] = [];
    const addon = defineAddon({
      ...base,
      store: "sqlite",
      settings,
      migrations: [
        {
          version: 1,
          statements: [
            defineInstallationTable({
              name: "audit",
              columnsSql: "name TEXT NOT NULL",
              primaryKeySql: "workspace_id, addon_id, name",
            }),
          ],
        },
      ],
      jobs: { export: preset({ id: "export", run: () => ({ done: true }) }) },
      onInstalled: {
        async handler(ctx) {
          expectTypeOf(ctx.settings).toEqualTypeOf<Values>();
          expect("clockify" in ctx).toBe(false);
          // @ts-expect-error Clockify refuses the new token until this handler has answered.
          expect(ctx.clockify).toBeUndefined();
          await ctx.db!.run(
            sql("INSERT INTO audit VALUES (?, ?, ?)", [ctx.workspaceId, ctx.addonId, "installed"]),
          );
          const started = await ctx.jobs.start("export", { subjectId: "first" });
          expect(started.status).toBe("started");
          if (started.status === "started")
            expect((await started.completion).status).toBe("succeeded");
          hooks.push("installed");
          observed.push(ctx.settings);
        },
      },
      onStatusChanged(ctx) {
        hooks.push(ctx.payload.status);
      },
      onSettingsUpdated: {
        uses: ["workspaces.get"],
        async handler(ctx) {
          expect((await ctx.clockify.workspaces.get()).id).toBe(ctx.workspaceId);
          hooks.push("settings");
          observed.push(ctx.settings);
        },
      },
      async onDeleted(ctx) {
        expect("clockify" in ctx).toBe(false);
        // @ts-expect-error Deleted installations have no live client.
        expect(ctx.clockify).toBeUndefined();
        expect(await ctx.db!.run(sql("SELECT * FROM audit"))).toEqual([]);
        hooks.push("deleted");
      },
      components: (component) => ({
        summary: component.sidebar({
          handler(ctx) {
            expectTypeOf(ctx.settings).toEqualTypeOf<Values>();
            return json({ days: ctx.settings.days, show: ctx.settings.show });
          },
        }),
      }),
      webhooks: (webhook) => [
        webhook({
          events: "NEW_TIME_ENTRY",
          mode: "once",
          key: (payload) => payload.id,
          handler(ctx) {
            expectTypeOf(ctx.payload).toEqualTypeOf<WebhookEventOf<"NEW_TIME_ENTRY">>();
            expectTypeOf(ctx.settings).toEqualTypeOf<Values>();
            observed.push(ctx.settings);
          },
        }),
      ],
    });
    const { emulator, app, ids } = await emulate(addon, { db, codec });
    expect(app.manifest.settings).toMatchObject({
      tabs: [
        {
          id: "display",
          name: "Display",
          header: { title: "Pick a display" },
          settings: [
            { id: "title", type: "TXT", accessLevel: "EVERYONE", placeholder: "Title" },
            { id: "days", type: "NUMBER", required: true },
            { id: "show", type: "CHECKBOX" },
            { id: "help", type: "LINK", copyable: true, readOnly: true },
          ],
          groups: [
            {
              id: "group",
              header: { title: "Audience settings" },
              description: "Choose viewers",
              settings: [
                { type: "DROPDOWN_SINGLE", allowedValues: ["week", "month"] },
                { type: "DROPDOWN_MULTIPLE" },
                { type: "USER_DROPDOWN_SINGLE" },
                { type: "USER_DROPDOWN_MULTIPLE" },
              ],
            },
          ],
        },
      ],
    });
    expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
    const [row] = await db.run(sql("SELECT * FROM clockify_installations"));
    expect(row.auth_token).toMatch(/^enc:v2:/);
    expect(row.webhooks_json).toContain("enc:v2:");
    expect(row.backend_url).toBe("https://api.clockify.me/api");
    const { installations } = app.stores;
    expect((await installations.load(ids.workspaceId, ids.addonId))?.authToken).toBe(
      emulator.authToken,
    );
    const update = (...fields: { id: string; value: unknown }[]) =>
      emulator.sendLifecycle("SETTINGS_UPDATED", {
        settings: fields.map((field) => ({ ...field, name: field.id })),
      });
    for (const [id, value] of Object.entries({
      days: "tomorrow",
      mode: "year",
      fields: ["unexpected"],
      users: [123],
      invalid: true,
    }))
      expect((await update({ id, value })).status).toBe(400);
    expect((await update({ id: "days", value: 42 }, { id: "days", value: 21 })).status).toBe(400);
    expect((await update({ id: "days", value: 5 }, { id: "show", value: true })).status).toBe(204);
    const changed = { ...defaults, days: 5, show: true };
    expect(await app.stores.settings.load(ids.workspaceId, ids.addonId)).toEqual({
      generation: row.generation,
      revision: 2,
      values: changed,
    });
    expect(await (await emulator.sendComponent()).json()).toEqual({ days: 5, show: true });
    expect((await emulator.sendWebhook("NEW_TIME_ENTRY", entry(ids.workspaceId))).status).toBe(204);
    expect(observed).toEqual([defaults, changed, changed]);
    expect((await emulator.sendLifecycle("STATUS_CHANGED", { status: "INACTIVE" })).status).toBe(
      204,
    );
    expect(await installations.getStatus(ids.workspaceId, ids.addonId)).toBe("INACTIVE");
    expect((await emulator.sendComponent()).status).toBe(403);
    expect((await emulator.sendWebhook("NEW_TIME_ENTRY", entry(ids.workspaceId))).status).toBe(403);
    expect((await emulator.sendLifecycle("STATUS_CHANGED", { status: "ACTIVE" })).status).toBe(204);
    const tables = [
      "clockify_installations",
      "clockify_settings",
      "clockify_installation_webhook_leases",
      "clockify_job_subjects",
      "clockify_job_receipts",
      "audit",
    ];
    for (const table of tables) expect(await db.run(sql("SELECT 1 FROM " + table))).toHaveLength(1);
    expect((await emulator.sendLifecycle("DELETED")).status).toBe(204);
    for (const table of tables) expect(await db.run(sql("SELECT 1 FROM " + table))).toHaveLength(0);
    expect((await emulator.sendLifecycle("DELETED")).status).toBe(204);
    expect(hooks).toEqual(["installed", "settings", "INACTIVE", "ACTIVE", "deleted", "deleted"]);
  });

  it("answers a webhook that meets a rate-limited read with 500 at once, so that Clockify redelivers it", async () => {
    const handler = async (ctx: { clockify: { workspaces: { get(): Promise<unknown> } } }) => {
      await ctx.clockify.workspaces.get();
    };
    const listener = webhook({ events: "NEW_TIME_ENTRY", uses: ["workspaces.get"], handler });
    const addon = defineAddon({ ...base, webhooks: { listener } });
    const { emulator, ids } = await emulate(addon, { onError: vi.fn() });
    await emulator.sendLifecycle("INSTALLED");
    emulator.inject({
      kind: "clockify-429",
      retryAfter: 0,
      remaining: 1,
      operation: "workspaces.get",
    });
    expect((await emulator.sendWebhook("NEW_TIME_ENTRY", entry(ids.workspaceId))).status).toBe(500);
    expect(
      emulator.requests
        .filter(({ action }) => action === "workspaces.get")
        .map(({ status }) => status),
    ).toEqual([429]);
  });

  it("cancels a lifecycle callback when deletion wins the race to load its client", async () => {
    const stores = createClockifyStores(sqlite());
    const callback = vi.fn(handler);
    const addon = defineAddon({
      ...base,
      onStatusChanged: { uses: ["workspaces.get"], handler: callback },
    });
    const { emulator } = await emulate(addon, { stores });
    await emulator.sendLifecycle("INSTALLED");
    const change = stores.installations.setStatus;
    vi.spyOn(stores.installations, "setStatus").mockImplementationOnce(
      async (workspaceId, addonId, status) => {
        const changed = await change(workspaceId, addonId, status);
        await stores.installations.delete({ workspaceId, addonId });
        return changed;
      },
    );
    expect((await emulator.sendLifecycle("STATUS_CHANGED", { status: "ACTIVE" })).status).toBe(401);
    expect(callback).not.toHaveBeenCalled();
    expect(emulator.requests).toHaveLength(0);
  });

  it("binds each update to the revision it saved even when another update completes first", async () => {
    const observed: unknown[] = [];
    const stores = createClockifyStores(sqlite());
    const addon = defineAddon({
      ...base,
      settings,
      onSettingsUpdated(ctx) {
        observed.push([ctx.payload.settings[0].value, ctx.settings.days, ctx.settings.title]);
      },
    });
    const { emulator } = await emulate(addon, { stores });
    await emulator.sendLifecycle("INSTALLED");
    const load = vi.spyOn(stores.settings, "load");
    const original = stores.settings.save;
    const update = (value: number) =>
      emulator.sendLifecycle("SETTINGS_UPDATED", {
        settings: [{ id: "days", name: "Days", value }],
      });
    vi.spyOn(stores.settings, "save").mockImplementationOnce(async (input) => {
      const accepted = await original(input);
      expect((await update(3)).status).toBe(204);
      return accepted;
    });
    expect((await update(2)).status).toBe(204);
    expect(load).toHaveBeenCalledTimes(2);
    expect(observed).toEqual([
      [3, 3, "Hello"],
      [2, 2, "Hello"],
    ]);
  });

  it("does not invoke hooks after a settings conflict or removal during an update", async () => {
    const seen = vi.fn(handler);
    const stores = createClockifyStores(sqlite());
    const addon = defineAddon({ ...base, settings, onSettingsUpdated: seen });
    const { emulator } = await emulate(addon, { stores });
    await emulator.sendLifecycle("INSTALLED");
    const save = vi.spyOn(stores.settings, "save");
    const update = () =>
      emulator.sendLifecycle("SETTINGS_UPDATED", {
        settings: [{ id: "days", name: "Days", value: 20 }],
      });
    save.mockResolvedValueOnce({ ok: false, reason: "revision-conflict" });
    expect((await update()).status).toBe(409);
    save.mockResolvedValueOnce({ ok: false, reason: "missing-installation" });
    expect((await update()).status).toBe(401);
    expect(seen).not.toHaveBeenCalled();
    expect((await update()).status).toBe(204);
    expect(seen).toHaveBeenCalledOnce();
  });

  it("widens generated setting defaults to their declared value types", async () => {
    const generated = managedSettings({
      tabs: [
        {
          id: "audit",
          name: "Audit",
          settings: [
            {
              id: "enabled",
              type: "CHECKBOX",
              accessLevel: "ADMINS",
              name: "Enabled",
              value: false,
            },
            { id: "limit", type: "NUMBER", accessLevel: "ADMINS", name: "Limit", value: 2 },
            { id: "name", type: "TXT", accessLevel: "ADMINS", name: "Name", value: "Report" },
          ],
        },
      ],
    });
    expectTypeOf<SettingsValues<typeof generated>>().toEqualTypeOf<{
      enabled: boolean;
      limit: number;
      name: string;
    }>();
    const addon = defineAddon({ ...base, settings: generated });
    expect((await addon.compile()).manifest.settings).toEqual({ tabs: generated.tabs });
  });

  it("applies marketplace setting constraints to arrays and maps", async () => {
    const field = text({ id: "duplicate", name: "Test", value: "default" });
    const invalid = [
      managedSettings({ tabs: [{ id: "u", name: "Empty" }] }),
      managedSettings({ tabs: [{ id: "dup", name: "Duplicates", settings: [field, field] }] }),
      managedSettings({
        tabs: {
          choose: {
            name: "Pick one",
            settings: { a: dropdown({ name: "Item", value: "none", allowedValues: ["one"] }) },
          },
        },
      }),
    ];
    for (const item of invalid)
      await expect(defineAddon({ ...base, settings: item }).compile()).rejects.toThrow(
        AddonDefinitionError,
      );
  });
});

describe("verified browser and application routes", () => {
  it("answers 404 when Clockify has no such record and 401 to a request with no credential", async () => {
    const addon = defineAddon({
      ...base,
      components: { home: component.sidebar({ handler }) },
      actions: { save: action({ path: "/api/save", handler: () => ({ ok: true }) }) },
      views: {
        project: view({
          path: "/api/project",
          query: { projectId: "string" },
          uses: ["projects.get"],
          async handler(ctx) {
            const { projectId } = ctx.query;
            return { name: (await ctx.clockify.projects.get({ projectId })).name };
          },
        }),
        broken: view({
          path: "/api/broken",
          handler() {
            throw new Error("bug");
          },
        }),
      },
    });
    const { emulator, app } = await emulate(addon, { onError: () => undefined });
    await emulator.sendLifecycle("INSTALLED");
    const [project] = emulator.state.projects;
    const known = await emulator.sendFromComponent("/api/project?projectId=" + project!.id);
    expect(known.status).toBe(200);
    for (const id of ["5eedf00000000000000000ff", "not-an-id", "z".repeat(24), "a b", "{}"]) {
      const missing = await emulator.sendFromComponent(
        "/api/project?projectId=" + encodeURIComponent(id),
      );
      expect(missing.status, id).toBe(404);
      expect(await missing.json()).toEqual({ error: "Clockify has no record with that ID." });
    }
    expect((await emulator.sendFromComponent("/api/broken")).status).toBe(500);
    for (const [method, path] of [
      ["GET", "/api/project"],
      ["POST", "/api/save"],
    ])
      expect(
        (await app.fetchHandler(new Request(base.baseUrl + path, { method }))).status,
        method,
      ).toBe(401);
    expect(
      (
        await app.fetchHandler(
          new Request(base.baseUrl + "/api/project", { headers: { "x-addon-token": "forged" } }),
        )
      ).status,
    ).toBe(403);
  });

  it("bounds viewer operations, supports exact-origin POST and GET, and handles hosted settings", async () => {
    const addon = defineAddon({
      ...base,
      settings: hostedSettings({
        handler: defineComponent({ title: "Configure", scriptPath: "/client.js" }),
        actions: {
          save: action({
            uses: ["workspaces.get"],
            async handler(ctx) {
              expect(ctx.body).toEqual({ active: true });
              expectTypeOf(ctx.clockify).not.toHaveProperty("tags");
              return Response.json({ workspaceId: (await ctx.clockify.workspaces.get()).id });
            },
          }),
        },
        views: {
          current: view({
            uses: ["users.getCurrentUser"],
            async handler(ctx) {
              return { user: (await ctx.clockify.users.getCurrentUser()).id };
            },
          }),
        },
      }),
      components: {
        home: component.sidebar({
          uses: ["workspaces.get"],
          async handler(ctx) {
            // @ts-expect-error The workspace has already been bound.
            expect(() => ctx.clockify.workspaces.get({ workspaceId: "another" })).toThrow(
              BridgeGuardError,
            );
            // @ts-expect-error A permission declared by another handler gives this page no access.
            expect(() => ctx.clockify.users.getCurrentUser()).toThrow(BridgeGuardError);
            return json({ workspaceId: (await ctx.clockify.workspaces.get()).id });
          },
        }),
      },
    });
    let session = "";
    const verified = await emulate(addon, {
      verifySession: async (request) =>
        request.headers["x-app-session"] === "session" ? session : undefined,
    });
    const { emulator, send, app } = verified;
    expect(app.manifest.settings).toBe("/settings");
    expect(app.manifest).not.toHaveProperty("selfHostedSettings");
    expect((await emulator.sendComponent()).status).toBe(403);
    await emulator.sendLifecycle("INSTALLED");
    expect(await (await emulator.sendComponent()).json()).toEqual({
      workspaceId: emulator.workspaceId,
    });
    const page = await emulator.sendComponent("/settings", { theme: "DARK", language: "pt_BR" });
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain(
      "frame-ancestors " + parentOrigin,
    );
    expect(await page.text()).toContain('lang="en" data-clockify-theme="dark"');
    expect(await (await send("/actions/save")).json()).toEqual({
      workspaceId: emulator.workspaceId,
    });
    expect(await (await send("/views/current", "GET")).json()).toEqual({ user: emulator.userId });
    for (const origin of [
      "",
      parentOrigin,
      base.baseUrl + ".other",
      base.baseUrl + "/",
      base.baseUrl + ",",
      base.baseUrl + ", " + base.baseUrl,
    ]) {
      expect((await send("/actions/save", "POST", origin)).status).toBe(403);
      expect((await send("/views/current", "GET", origin)).status).toBe(403);
    }
    expect((await send("/actions/save", "GET")).status).toBe(405);
    expect((await send("/actions/save", "POST", base.baseUrl, "invalid")).status).toBe(401);
    expect((await send("/actions/save", "POST", base.baseUrl, "")).status).toBe(401);
    expect((await send("/views/current?auth_token=second", "GET")).status).toBe(401);
    session = verified.viewer;
    const sessionView = await app.fetchHandler(
      new Request(base.baseUrl + "/views/current", {
        headers: { origin: base.baseUrl, "x-app-session": "session" },
      }),
    );
    expect(sessionView.status).toBe(200);
    // A session opens views and actions. A page needs the token that Clockify gives it.
    const sessionPage = await app.fetchHandler(
      new Request(base.baseUrl + "/settings", {
        headers: { origin: base.baseUrl, "x-app-session": "session" },
      }),
    );
    expect(sessionPage.status).toBe(401);
    expect((await emulator.sendLifecycle("DELETED")).status).toBe(204);
    expect((await emulator.sendComponent()).status).toBe(403);
    expect((await emulator.sendComponent("/settings")).status).toBe(403);
    const member = await emulate(addon, {}, "member");
    await member.emulator.sendLifecycle("INSTALLED");
    expect((await member.emulator.sendComponent("/settings")).status).toBe(403);
    expect((await member.send("/actions/save")).status).toBe(403);
    expect((await member.send("/views/current", "GET")).status).toBe(403);
  });

  it("rejects body parsers on GET views from JavaScript callers", async () => {
    const read = { parseBody: () => 1, handler };
    await expect(
      defineAddon({ ...base, views: { read: read as never } }).compile(),
    ).rejects.toThrow(/parseBody/);
  });

  it("serializes each view value once and maps nested fields and array elements", async () => {
    const self = view({
      handler: () => ({
        n: 1,
        toJSON() {
          return this;
        },
      }),
    });
    const date = view({ handler: () => new Date(0) });
    const returned = view({ handler: () => ({ toJSON: () => new Date(0) }) });
    const nested = view({ handler: () => ({ toJSON: () => ({ at: new Date(0) }) }) });
    const values = view({ handler: () => ["ok", undefined] });
    const tuple = view({ handler: () => ({ toJSON: () => [new Date(0), undefined] }) });
    const signed = await emulate(
      defineAddon({
        ...base,
        components: { home: component.sidebar({ handler }) },
        views: { self, date, returned, nested, values, tuple },
      }),
    );
    await signed.emulator.sendLifecycle("INSTALLED");
    await signed.emulator.sendComponent();
    const dispatch: typeof fetch = async (path, init) => {
      const headers = new Headers(init?.headers);
      headers.set("sec-fetch-site", "same-origin");
      return signed.app.fetchHandler(new Request(base.baseUrl + path, { ...init, headers }));
    };
    const get = <V>(name: string) => callView<V>("/views/" + name, signed.viewer, dispatch);
    const iso = "1970-01-01T00:00:00.000Z";
    expect(await get<typeof self>("self")).toStrictEqual({ n: 1 });
    expect(await get<typeof date>("date")).toBe(iso);
    expect(await get<typeof returned>("returned")).toStrictEqual({});
    expect(await get<typeof nested>("nested")).toStrictEqual({ at: iso });
    expect(await get<typeof values>("values")).toStrictEqual(["ok", null]);
    expect(await get<typeof tuple>("tuple")).toStrictEqual([iso, null]);
  });

  it("accepts browser same-origin metadata for views and requires exact action origins", async () => {
    const current = view({ handler: () => ({ status: "active", items: ["one"] }) });
    const save = action({
      parseBody(input) {
        if (
          !input ||
          typeof input !== "object" ||
          !("page" in input) ||
          typeof input.page !== "number"
        )
          throw TypeError();
        return { page: input.page };
      },
      handler: (ctx) => ({ body: "raw", page: ctx.body.page }),
    });
    const convert = action({
      parseBody(input: { countText: string }) {
        if (typeof input.countText !== "string") throw TypeError();
        return { count: Number(input.countText) };
      },
      handler: (ctx) => json({ count: ctx.body.count, at: new Date(0) }),
    });
    const scriptPath = "/assets/client.js",
      stylePath = "/assets/page.css";
    const addon = defineAddon({
      ...base,
      assets: {
        [scriptPath]: { type: "module", body: "export const loaded = true;" },
        [stylePath]: { type: "style", body: "main {display:block}" },
      },
      components: {
        home: component.sidebar({
          handler: defineComponent({ title: "Panel", scriptPath, stylePath }),
        }),
      },
      views: { current },
      actions: { save, convert },
    });
    const signed = await emulate(addon);
    const { app, emulator } = signed;
    await emulator.sendLifecycle("INSTALLED");
    const page = await (await emulator.sendComponent()).text();
    for (const [path, mime] of [
      [scriptPath, "text/javascript"],
      [stylePath, "text/css"],
    ]) {
      expect(page).toContain(path);
      const asset = await app.fetchHandler(new Request(base.baseUrl + path));
      expect(asset.headers.get("content-type")).toContain(mime);
      expect(asset.headers.get("x-content-type-options")).toBe("nosniff");
      expect(await asset.text()).toBe(addon.definition.assets![path].body);
    }
    const dispatch: typeof fetch = async (path, init) => {
      const headers = new Headers(init?.headers);
      headers.set("sec-fetch-site", "same-origin");
      if (init?.method === "POST") headers.set("origin", base.baseUrl);
      return app.fetchHandler(new Request(base.baseUrl + path, { ...init, headers }));
    };
    expect(await callView<typeof current>("/views/current", signed.viewer, dispatch)).toEqual({
      status: "active",
      items: ["one"],
    });
    expect(
      await callAction<typeof save>("/actions/save", { page: 2 }, signed.viewer, dispatch),
    ).toEqual({ body: "raw", page: 2 });
    await expect(
      callAction("/actions/save", { page: "bad" }, signed.viewer, dispatch),
    ).rejects.toThrow(/400/);
    expect(
      await callAction<typeof convert>(
        "/actions/convert",
        { countText: "42" },
        signed.viewer,
        dispatch,
      ),
    ).toEqual({
      count: 42,
      at: "1970-01-01T00:00:00.000Z",
    });
    await expect(
      callAction("/actions/convert", { count: 42 }, signed.viewer, dispatch),
    ).rejects.toThrow(/400/);
    for (const [origin, site, get, post] of [
      [undefined, undefined, 403, 403],
      [undefined, "same-origin", 200, 403],
      [undefined, "same-site", 403, 403],
      [undefined, "cross-site", 403, 403],
      [base.baseUrl, "cross-site", 403, 403],
      ["https://other.example", "same-origin", 403, 403],
      [base.baseUrl, "same-origin", 200, 200],
      [base.baseUrl, undefined, 200, 200],
    ] as const) {
      for (const [method, path, status] of [
        ["GET", "/views/current", get],
        ["POST", "/actions/save", post],
      ] as const) {
        const result = await app.fetchHandler(
          new Request(base.baseUrl + path, {
            method,
            headers: {
              ...(origin && { origin }),
              ...(site && { "sec-fetch-site": site }),
              "x-addon-token": signed.viewer,
            },
            ...(method === "POST" && { body: '{"page":3}' }),
          }),
        );
        expect(result.status, path + " " + origin + " " + site).toBe(status);
      }
    }
  });

  it("keeps status-only data as JSON on actions and views and legacy HTTP on pages", async () => {
    const empty = () => ({ status: 204 });
    const ok = () => ({ status: 200 });
    const signed = await emulate(
      defineAddon({
        ...base,
        components: { home: component.sidebar({ handler }) },
        settings: hostedSettings({
          handler: () =>
            httpResponse({ status: 204, headers: { "x-page": ["settings", "hosted"] } }),
        }),
        actions: { empty: action({ handler: empty }), ok: action({ handler: ok }) },
        views: { empty: view({ handler: empty }), ok: view({ handler: ok }) },
      }),
    );
    await signed.emulator.sendLifecycle("INSTALLED");
    expect((await signed.emulator.sendComponent()).status).toBe(204);
    const page = await signed.emulator.sendComponent("/settings");
    expect(page.status).toBe(204);
    expect(page.headers.get("x-page")).toContain("hosted");
    for (const [group, method] of [
      ["actions", "POST"],
      ["views", "GET"],
    ]) {
      for (const [name, status] of [
        ["empty", 204],
        ["ok", 200],
      ] as const) {
        const reply = await signed.send(`/${group}/${name}`, method);
        expect(reply.status).toBe(200);
        expect(reply.headers.get("content-type")).toContain("application/json");
        expect(await reply.json()).toEqual({ status });
      }
    }
  });

  it.each([
    [
      { status: 503, headers: { "retry-after": 30 } },
      'its "retry-after" header is not a string or an array of strings',
    ],
    [{ status: "ok" }, "its status is not an integer from 100 to 599"],
    [{ headers: "title" }, "its header list is not an object"],
    [{ body: 42 }, "its content is not a string or an object"],
  ])(
    "answers 500 when a lifecycle or webhook result %j has only response fields and one is invalid",
    async (result, problem) => {
      const onError = vi.fn();
      const handler = () => result;
      const { emulator, ids } = await emulate(
        defineAddon({
          ...base,
          // @ts-expect-error Only JavaScript can return an untagged response.
          onInstalled: handler,
          // @ts-expect-error Only JavaScript can return an untagged response.
          webhooks: [webhook({ events: "NEW_TIME_ENTRY", handler })],
        }),
        { onError },
      );
      const installed = await emulator.sendLifecycle("INSTALLED");
      const delivered = await emulator.sendWebhook("NEW_TIME_ENTRY", entry(ids.workspaceId));
      expect([installed.status, delivered.status]).toEqual([500, 500]);
      const expected = `The handler returned only HTTP response fields, but ${problem}. Fix it, or return json(value) to send the object as JSON.`;
      expect(onError.mock.calls.map(([{ message }]) => message)).toEqual([expected, expected]);
    },
  );

  it.each([
    [
      { status: 503, headers: { "retry-after": 30 } },
      'its "retry-after" header is not a string or an array of strings',
    ],
    [{ status: "ok" }, "its status is not an integer from 100 to 599"],
    [{ headers: "title" }, "its header list is not an object"],
    [{ body: 42 }, "its content is not a string or an object"],
  ])(
    "answers 500 when a component, settings page or link page result %j has only response fields and one is invalid",
    async (result, problem) => {
      const onError = vi.fn();
      const handler = () => result;
      const { app, emulator, ids } = await emulate(
        defineAddon({
          ...base,
          // @ts-expect-error Only JavaScript can return an untagged response.
          components: { home: component.sidebar({ handler }) },
          // @ts-expect-error Only JavaScript can return an untagged response.
          settings: hostedSettings({ handler }),
          // @ts-expect-error Only JavaScript can return an untagged response.
          links: { review: linkPage({ handler }) },
        }),
        { onError },
      );
      await emulator.sendLifecycle("INSTALLED");
      const { hash } = new URL(await app.links(ids).url("review", { subject: "entry-1" }));
      const credential = decodeURIComponent(hash.slice("#link=".length));
      const replies = [
        await emulator.sendComponent(),
        await emulator.sendComponent("/settings"),
        await app.fetchHandler(
          new Request(base.baseUrl + "/links/review", { headers: { [LINK_HEADER]: credential } }),
        ),
      ];
      expect(replies.map(({ status }) => status)).toEqual([500, 500, 500]);
      const expected = `The handler returned only HTTP response fields, but ${problem}. Fix it, or return json(value) to send the object as JSON.`;
      expect(onError.mock.calls.map(([{ message }]) => message)).toEqual([
        expected,
        expected,
        expected,
      ]);
    },
  );

  it("sends a valid untagged response from a JavaScript component handler as that response", async () => {
    const handler = (): unknown => ({ status: 204, headers: { "x-probe": "1" } });
    const { emulator } = await emulate(
      defineAddon({
        ...base,
        // @ts-expect-error Only JavaScript can return an untagged response.
        components: { home: component.sidebar({ handler }) },
      }),
    );
    await emulator.sendLifecycle("INSTALLED");
    const page = await emulator.sendComponent();
    expect([page.status, page.headers.get("x-probe")]).toEqual([204, "1"]);
  });

  it("returns action data as JSON and honors explicit HTTP responses", async () => {
    const results = [
      ["Hello", "Hello"],
      [
        { body: "raw", page: 2 },
        { body: "raw", page: 2 },
      ],
      [
        { status: 200, items: [1] },
        { status: 200, items: [1] },
      ],
      [
        { status: "active", items: [1] },
        { status: "active", items: [1] },
      ],
      [{ status: "active" }, { status: "active" }],
      [{ headers: "title" }, { headers: "title" }],
      [{ body: 42 }, { body: 42 }],
      [json({ body: "text" }), { body: "text" }],
      [json({ status: 204 }), { status: 204 }],
      [httpResponse({ body: "text", status: 201 }), "text"],
      [
        httpResponse({ status: 201, headers: { "content-type": "text/plain" }, body: "created" }),
        "created",
      ],
      [httpResponse({ status: 204 }), undefined],
      [{ body: "raw" }, { body: "raw" }],
      [{ headers: { "x-title": "hello" } }, { headers: { "x-title": "hello" } }],
      [new Response("plain"), "plain"],
      [undefined, undefined],
    ] as const;
    const signed = await emulate(
      defineAddon({
        ...base,
        components: { home: component.sidebar({ handler }) },
        actions: Object.fromEntries(
          results.map(([value], index) => [String(index), action({ handler: () => value })]),
        ),
      }),
    );
    await signed.emulator.sendLifecycle("INSTALLED");
    await signed.emulator.sendComponent();
    for (const [index, [, expected]] of results.entries()) {
      const path = "/actions/" + index;
      const response = await signed.send(path);
      expect(await callAction(path, {}, signed.viewer, async () => response)).toEqual(expected);
    }
  });

  it("validates asset types, reserved paths, and parsers before binding", async () => {
    for (const assets of [
      { "/a": { type: "img", body: "x" } },
      { "/a": { type: "constructor", body: "x" } },
      { "/a": { type: "module", body: 0 } },
      { "/manifest": { type: "style", body: "css" } },
    ])
      await expect(defineAddon({ ...base, assets: assets as never }).compile()).rejects.toThrow(
        AddonDefinitionError,
      );
    await expect(
      defineAddon({
        ...base,
        actions: { save: action({ handler, parseBody: 42 as never }) },
      }).compile(),
    ).rejects.toThrow(/parseBody/);
  });

  it("infers named action and view settings and supports JSON strings and Fetch responses", async () => {
    const addon = defineAddon({
      ...base,
      settings,
      actions: (action) => ({
        title: action({
          handler(ctx) {
            expectTypeOf(ctx.settings).toEqualTypeOf<Values>();
            return ctx.settings.title;
          },
        }),
      }),
      views: (view) => ({
        days: view({
          handler(ctx) {
            expectTypeOf(ctx.settings.days).toBeNumber();
            const headers = new Headers({ "x-days": "true" });
            for (const cookie of ["session=1; Path=/", "csrf=2"])
              headers.append("set-cookie", cookie);
            return new Response(String(ctx.settings.days), { headers });
          },
        }),
        empty: view({ handler: () => new Response(null, { status: 204 }) }),
        show: view({ handler: (ctx) => ctx.settings.show }),
        limit: view({ handler: (ctx) => ctx.settings.days }),
        none: view({ handler: () => null }),
      }),
      components: { home: component.sidebar({ handler }) },
    });
    const { emulator, send } = await emulate(addon);
    await emulator.sendLifecycle("INSTALLED");
    await emulator.sendComponent();
    const title = await send("/actions/title");
    expect(title.headers.get("content-type")).toContain("application/json");
    expect(await title.json()).toBe("Hello");
    const days = await send("/views/days", "GET");
    expect(days.headers.get("x-days")).toBe("true");
    expect(days.headers.getSetCookie()).toEqual(["session=1; Path=/", "csrf=2"]);
    expect(await days.text()).toBe("7");
    expect((await send("/views/empty", "GET")).status).toBe(204);
    expect(await (await send("/views/show", "GET")).json()).toBe(false);
    expect(await (await send("/views/limit", "GET")).json()).toBe(7);
    expect(await (await send("/views/none", "GET")).json()).toBeNull();
  });

  it("verifies the installation credential, viewer, webhook token and lifecycle identity independently", async () => {
    const keys = await generateTestKeys();
    const parser = new ClockifySignatureParser(base.key, keys.publicKey);
    const payload = buildInstalledPayload();
    const { workspaceId, addonId, addonUserId, apiUrl } = payload;
    const claims = { workspaceId, addonId };
    const sign = (values: object, includeExpiration = true) =>
      signTestToken(keys.privateKey, base.key, { ...claims, ...values }, { includeExpiration });
    const lifecycle = await sign({}, false);
    const service = {
      user: addonUserId,
      backendUrl: apiUrl,
      reportsUrl: "https://reports.api.clockify.me",
    };
    const authToken = await sign(service, false);
    const hook = await sign({ delivery: "one" }, false);
    const path = "/webhooks/new-tag";
    const installed = {
      ...payload,
      authToken,
      webhooks: [{ path, webhookType: "ADDON", authToken: hook }],
    };
    const calls = vi.fn(handler);
    const decode = vi.fn(decodeWebhookPayload);
    const addon = defineAddon({
      ...base,
      webhooks: [webhook({ events: "NEW_TAG", handler: calls })],
      components: { page: component.teamTab({ accessLevel: "ADMINS", handler: calls }) },
    });
    const app = await addon.instantiate({ parser, parentOrigin, decodeWebhookPayload: decode });
    const install = (body: object) =>
      app.handle(createTestLifecycleRequest(lifecycle, body, { path: "/lifecycle/installed" }));
    for (const override of [
      { addonId: "other" },
      { authToken: "invalid" },
      { apiUrl: "https://different.example/api" },
      { authToken: await sign({ ...service, user: "other" }) },
      { authToken: await sign({ ...service, workspaceId: "other" }) },
      { authToken: await sign({ ...service, reportsUrl: "https://different.example/report" }) },
      { authToken: await sign({}) },
    ])
      expect((await install({ ...installed, ...override })).status).toBe(401);
    expect(await app.stores.installations.load(workspaceId, addonId)).toBeNull();
    expect((await install(installed)).status).toBe(204);
    const componentRequest = (token: string) =>
      app.handle(createTestComponentRequest(token, { path: "/components/page" }));
    expect((await componentRequest(authToken)).status).toBe(401);
    expect((await componentRequest(await sign(service))).status).toBe(401);
    expect(
      (await componentRequest(await sign({ ...service, workspaceRole: "REGULAR_USER" }))).status,
    ).toBe(403);
    expect(
      (await componentRequest(await sign({ ...service, workspaceRole: "ADMIN" }, false))).status,
    ).toBe(401);
    const send = (token: string, event: string) =>
      app.handle(createTestWebhookRequest(token, event, { workspaceId, id: "1" }, { path }));
    expect((await send(await sign({ delivery: "two" }), "NEW_TAG")).status).toBe(401);
    expect((await send(hook, "TAG_UPDATED")).status).toBe(401);
    expect(calls).not.toHaveBeenCalled();
    expect(decode).not.toHaveBeenCalled();
    expect((await send(hook, "NEW_TAG")).status).toBe(204);
    expect(decode).toHaveBeenCalledWith("NEW_TAG", { workspaceId, id: "1" }, { workspaceId });
    // Another workspace is refused, and so is none for a tag: only the recorded invoice and user
    // deliveries may omit it (the local-host tests deliver those through the same runtime).
    const deliver = (body: object) =>
      app.handle(createTestWebhookRequest(hook, "NEW_TAG", body, { path }));
    expect((await deliver({ workspaceId: "other", id: "2" })).status).toBe(401);
    expect((await deliver({ id: "3" })).status).toBe(401);
    expect(
      (await componentRequest(await sign({ ...service, workspaceRole: "ADMIN" }))).status,
    ).toBe(204);
    expect(calls).toHaveBeenCalledTimes(2);
  });
});

function latch() {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { ready, release };
}

it("asks for a retry when a once-only duplicate waits past the incumbent deadline", async () => {
  let time = 0;
  const db = sqlite();
  const handler = vi.fn(() => httpResponse({ status: 204 }));
  const addon = defineAddon({
    ...base,
    webhooks: {
      tag: webhook({ events: "NEW_TAG", mode: "once", key: () => "event", handler }),
    },
  });
  const { emulator, app, ids } = await emulate(addon, { db, now: () => time, webhookLeaseMs: 10 });
  await emulator.sendLifecycle("INSTALLED");
  const { path } = app.manifest.webhooks![0];
  const key = JSON.stringify(["once", path, "NEW_TAG", "event"]);
  const once = app.stores.reconcileLeases.once(ids.workspaceId, ids.addonId);
  expect(await once.claim(key, "A", 10)).toBe(true);
  time = 9;
  const atomic = db.atomic;
  vi.spyOn(db, "atomic").mockImplementationOnce(async (batch) => {
    const rows = await atomic(batch);
    time = 11;
    return rows;
  });
  const send = () =>
    emulator.sendWebhook("NEW_TAG", { id: "tag", name: "Audit", ...ids, userId: "u1" });
  expect((await send()).status).toBe(503);
  expect(handler).not.toHaveBeenCalled();
  expect((await send()).status).toBe(204);
  expect(handler).toHaveBeenCalledOnce();
});

describe.each(["memory", "sqlite"] as const)("%s webhook delivery", (store) => {
  it.each([429, 500])("reports HTTP %i once when the pass loses its lease", async (status) => {
    let time = 0;
    const { app, emulator, ids } = await emulate(defineAddon({ ...base, store }), {
      db: store === "sqlite" ? sqlite() : undefined,
      now: () => time,
    });
    await emulator.sendLifecycle("INSTALLED");
    const lease = { ...ids, key: "expired", owner: "A", leaseMs: 10 };
    const report = vi.fn();
    const result = await reconcile(
      app.stores.reconcileLeases,
      lease,
      async () => {
        time = 10;
        return { status };
      },
      report,
    );
    expect(result.status).toBe(503);
    expect(report).toHaveBeenCalledExactlyOnceWith(
      new Error(`Reconciliation pass returned HTTP ${status}.`),
    );
  });

  it("keeps a successful trailing pass, reports the first failure, and releases a busy key at the bound", async () => {
    const { app, emulator, ids } = await emulate(defineAddon({ ...base, store }), {
      db: store === "sqlite" ? sqlite() : undefined,
    });
    await emulator.sendLifecycle("INSTALLED");
    const leases = app.stores.reconcileLeases;
    const lease = { ...ids, key: "busy", owner: "A", leaseMs: 10000 };
    const report = vi.fn();
    const failure = new Error("first");
    const dirty = async () =>
      expect(await leases.startReconcile({ ...lease, owner: "B" })).toBe("dirty");
    let calls = 0;
    const work = async () => {
      if (++calls === 1) {
        await dirty();
        throw failure;
      }
      return { status: 201 };
    };
    expect(await reconcile(leases, lease, work, report)).toEqual({ status: 201 });
    expect(report).toHaveBeenCalledExactlyOnceWith(failure);
    expect(calls).toBe(2);
    calls = 0;
    expect(
      await reconcile(
        leases,
        lease,
        async () => {
          calls++;
          await dirty();
          return { status: 200 };
        },
        report,
      ),
    ).toEqual({ status: 503 });
    expect(calls).toBe(MAX_RECONCILE_PASSES);
    expect(await reconcile(leases, lease, work, report)).toEqual({ status: 201 });
    const unavailable = new Error("storage unavailable");
    await expect(
      reconcile(
        {
          ...leases,
          startReconcile: async () => {
            throw unavailable;
          },
        },
        lease,
        work,
        report,
      ),
    ).rejects.toBe(unavailable);
    const finishing = new Error("finalizer");
    await expect(
      reconcile(
        {
          ...leases,
          finishReconcile: async () => {
            throw finishing;
          },
        },
        lease,
        async () => {
          throw failure;
        },
        report,
      ),
    ).rejects.toBe(finishing);
    expect(report).toHaveBeenCalledTimes(2);
  });

  it("takes the lease when its owner finishes before the overlapping delivery is stored", async () => {
    const { app, emulator, ids } = await emulate(defineAddon({ ...base, store }), {
      db: store === "sqlite" ? sqlite() : undefined,
    });
    await emulator.sendLifecycle("INSTALLED");
    const leases = app.stores.reconcileLeases;
    const lease = { ...ids, key: "race", owner: "B", leaseMs: 10000 };
    const owner = { ...lease, owner: "A" };
    expect(await leases.startReconcile(owner)).toBe("acquired");
    const work = vi.fn(async () => ({ status: 204 }));
    const hold = async () => {
      expect(await leases.finishReconcile(owner)).toBe("again");
      expect(await leases.finishReconcile(owner)).toBe("idle");
      return true;
    };
    expect(await reconcile(leases, lease, work, vi.fn(), hold)).toEqual({ status: 204 });
    expect(work).toHaveBeenCalledOnce();
  });

  it("reports a third failed dirty pass once and returns 503", async () => {
    const { app, emulator, ids } = await emulate(defineAddon({ ...base, store }), {
      db: store === "sqlite" ? sqlite() : undefined,
    });
    await emulator.sendLifecycle("INSTALLED");
    const leases = app.stores.reconcileLeases;
    const lease = { ...ids, key: "busy", owner: "A", leaseMs: 10000 };
    const report = vi.fn();
    const failure = new Error("third");
    let calls = 0;
    const result = await reconcile(
      leases,
      lease,
      async () => {
        await leases.startReconcile({ ...lease, owner: "B" });
        if (++calls === MAX_RECONCILE_PASSES) throw failure;
        return { status: 204 };
      },
      report,
    );
    expect(result.status).toBe(503);
    expect(calls).toBe(3);
    expect(report).toHaveBeenCalledExactlyOnceWith(failure);
    expect(await leases.startReconcile(lease)).toBe("acquired");
  });

  it("decodes the signed event, coalesces only overlapping work, and releases failed attempts", async () => {
    const entered = latch(),
      finish = latch();
    let calls = 0;
    let fail = false;
    const addon = defineAddon({
      ...base,
      store,
      webhooks: {
        entry: webhook({
          events: "NEW_TIME_ENTRY",
          uses: ["workspaces.get"],
          coalesceKey: (payload, claims) => claims.workspaceId + payload.id,
          async handler(ctx) {
            expectTypeOf(ctx.payload).toEqualTypeOf<WebhookEventOf<"NEW_TIME_ENTRY">>();
            expect(ctx.payload.event).toBe("NEW_TIME_ENTRY");
            expect(ctx.payload.workspaceId).toBe(ctx.clockify.workspaceId);
            expect(ctx.db?.dialect).toBe(store === "memory" ? undefined : "sqlite");
            expect((await ctx.clockify.workspaces.get()).id).toBe(ctx.workspaceId);
            calls++;
            if (fail) throw new Error("Retry this pass");
            if (calls === 1) {
              entered.release();
              await finish.ready;
            }
          },
        }),
      },
    });
    const { emulator, ids } = await emulate(addon, {
      db: store === "sqlite" ? sqlite() : undefined,
    });
    await emulator.sendLifecycle("INSTALLED");
    const body = entry(ids.workspaceId);
    const deliver = (payload: object = body) => emulator.sendWebhook("NEW_TIME_ENTRY", payload);
    expect((await deliver({ workspaceId: ids.workspaceId })).status).toBe(400);
    expect((await deliver({ ...body, workspaceId: "other" })).status).toBe(401);
    expect((await deliver({ ...body, event: "TIME_ENTRY_UPDATED" })).status).toBe(401);
    expect(calls).toBe(0);
    const first = deliver();
    await entered.ready;
    const change = (description: string) => deliver({ ...body, description });
    const overlapping = await Promise.all([change("a"), change("b"), deliver()]);
    // The last one is the running delivery again.
    expect(overlapping.map((r) => r.status)).toEqual([202, 202, 503]);
    expect(calls).toBe(1);
    finish.release();
    expect((await first).status).toBe(204);
    expect(calls).toBe(2);
    expect((await deliver()).status).toBe(204);
    expect(calls).toBe(3);
    fail = true;
    expect((await deliver()).status).toBe(500);
    fail = false;
    expect((await deliver()).status).toBe(204);
    expect(calls).toBe(5);
  });

  it("reports a signed webhook whose body it refuses, because Clockify sends the same body again", async () => {
    const onError = vi.fn();
    const handler = vi.fn();
    const addon = defineAddon({
      ...base,
      webhooks: { entry: webhook({ events: "NEW_TIME_ENTRY", handler }) },
    });
    const { emulator, ids } = await emulate(addon, { onError });
    await emulator.sendLifecycle("INSTALLED");
    const deliver = (payload: object) => emulator.sendWebhook("NEW_TIME_ENTRY", payload);
    // The API gives a rate as an object, and a webhook gives it as a number.
    const record = { ...entry(ids.workspaceId), hourlyRate: { amount: 5000, currency: "USD" } };
    expect((await deliver(record)).status).toBe(400);
    expect((await deliver(entry("other"))).status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
    const refusal = "A signed NEW_TIME_ENTRY webhook was refused, and no handler ran: ";
    expect(onError.mock.calls.map(([{ message }, { source }]) => [source, message])).toEqual([
      ["router", refusal + "Invalid payload for NEW_TIME_ENTRY."],
      ["router", refusal + "Missing or conflicting webhook workspace."],
    ]);
  });

  it("derives stable keys from assignment, rate and balance events and releases expired leases", async () => {
    let now = 10;
    const seen: string[] = [];
    const addon = defineAddon({
      ...base,
      store,
      webhooks: [
        webhook({
          events: ["ASSIGNMENT_UPDATED", "COST_RATE_UPDATED", "BALANCE_UPDATED"],
          handler({ event }) {
            seen.push(event);
            if (seen.length === 1) now += 101;
          },
        }),
      ],
    });
    const { app, emulator, ids } = await emulate(addon, {
      db: store === "sqlite" ? sqlite() : undefined,
      now: () => now,
      webhookLeaseMs: 100,
    });
    await emulator.sendLifecycle("INSTALLED");
    const { workspaceId, addonId } = ids;
    const member = { workspaceId, userId: "person" };
    const assignment = () =>
      // The recorded shape: the assignment's own id names it.
      emulator.sendWebhook("ASSIGNMENT_UPDATED", { ...member, id: "slot", projectId: "p" });
    expect((await assignment()).status).toBe(503);
    expect((await assignment()).status).toBe(204);
    expect(
      (
        await emulator.sendWebhook("BALANCE_UPDATED", {
          ...member,
          value: "10",
          note: "ok",
          updatedBy: "user",
        })
      ).status,
    ).toBe(204);
    expect(
      (
        await emulator.sendWebhook("COST_RATE_UPDATED", {
          workspaceId,
          rateChangeSource: "project",
          currency: { id: "dollar", code: "USD" },
          amount: 12,
          since: "today",
          modifiedEntity: {
            userId: "person",
            hourlyRate: { amount: 5 },
            costRate: { amount: 12 },
            targetId: "target",
            membershipType: "type",
            membershipStatus: "active",
          },
        })
      ).status,
    ).toBe(204);
    expect(seen).toEqual([
      "ASSIGNMENT_UPDATED",
      "ASSIGNMENT_UPDATED",
      "BALANCE_UPDATED",
      "COST_RATE_UPDATED",
    ]);
    const lease = { ...ids, key: "pending", owner: "owner", leaseMs: 100 };
    expect(await app.stores.reconcileLeases.startReconcile(lease)).toBe("acquired");
    const once = app.stores.reconcileLeases.once(workspaceId, addonId);
    expect(await once.claim("pending", "owner", 100)).toBe(true);
    expect(await once.complete("pending", "owner")).toBe(true);
    expect(await app.stores.reconcileLeases.finishReconcile(lease)).toBe("idle");
    expect(await once.claimState!("pending", "second", 100)).toBe("completed");
    await app.stores.reconcileLeases.clearForInstallation(workspaceId, addonId);
    if (store === "memory") await expect(once.claim("new", "next", 100)).rejects.toThrow(/Missing/);
    const retained = app.stores.reconcileLeases.once(workspaceId, addonId);
    expect(await app.stores.reconcileLeases.finishReconcile(lease)).toBe("lost");
    await emulator.sendLifecycle("DELETED");
    expect(await app.stores.reconcileLeases.startReconcile(lease)).toBe("missing-installation");
    await expect(retained.claim("new", "next", 100)).rejects.toThrow(/Missing/);
    if (store === "memory") {
      await emulator.sendLifecycle("INSTALLED");
      await expect(retained.claim("new", "next", 100)).rejects.toThrow(/Missing/);
      await expect(retained.complete("new", "next")).rejects.toThrow(/Missing/);
      await expect(retained.release("new", "next")).rejects.toThrow(/Missing/);
      await emulator.sendLifecycle("DELETED");
    }
    expect(
      await app.stores.settings.save({
        ...ids,
        expectedGeneration: crypto.randomUUID(),
        expectedRevision: 0,
        values: {},
      }),
    ).toMatchObject({ ok: false, reason: "missing-installation" });
  });

  it("shares an explicit event path, releases 429 and 5xx responses and scopes once-only work to an installation", async () => {
    let attempts = 0;
    const entered = latch(),
      release = latch();
    const addon = defineAddon({
      ...base,
      store,
      webhooks: [
        webhook({
          path: "/hooks/entry",
          events: ["NEW_TIME_ENTRY", "TIMER_STOPPED"],
          mode: "once",
          key: (payload, claims) => payload.id && claims.workspaceId + payload.id,
          async handler(ctx) {
            expectTypeOf(ctx.payload).toEqualTypeOf<
              WebhookEventOf<"NEW_TIME_ENTRY" | "TIMER_STOPPED">
            >();
            attempts++;
            if (attempts === 1) return httpResponse({ status: 503 });
            if (attempts === 2) return httpResponse({ status: 429 });
            if (attempts === 3) {
              entered.release();
              await release.ready;
            }
            return httpResponse({ status: 200 });
          },
        }),
      ],
    });
    const { emulator, ids } = await emulate(addon, {
      db: store === "sqlite" ? sqlite() : undefined,
    });
    await emulator.sendLifecycle("INSTALLED");
    const send = (id = "same", name = "NEW_TIME_ENTRY") =>
      emulator.sendWebhook(name, { ...entry(ids.workspaceId), id });
    expect((await send("")).status).toBe(400);
    expect((await send()).status).toBe(503);
    expect((await send()).status).toBe(429);
    const accepted = send();
    await entered.ready;
    expect((await send()).status).toBe(503);
    release.release();
    expect((await accepted).status).toBe(200);
    expect((await send()).status).toBe(204);
    expect(attempts).toBe(3);
    expect((await send("same", "TIMER_STOPPED")).status).toBe(200);
    expect((await send("new")).status).toBe(200);
    expect(attempts).toBe(5);
    expect((await emulator.sendLifecycle("DELETED")).status).toBe(204);
    await emulator.sendLifecycle("INSTALLED");
    expect((await send()).status).toBe(200);
    expect(attempts).toBe(6);
  });

  it.each(["managed", "hosted"] as const)(
    "fences every %s settings write across deletion and reinstallation",
    async (mode) => {
      const paused = latch(),
        resume = latch();
      const dispatch = vi.fn(async () => Response.json({ id: "tag", name: "Changed" }));
      let callbacks = 0;
      const { app, emulator, ids } = await emulate(
        defineAddon({
          ...base,
          store,
          settings: mode === "managed" ? settings : hostedSettings({ handler }),
          onSettingsUpdated: {
            uses: ["tags.create"],
            async handler(ctx) {
              callbacks++;
              if (callbacks === 1) {
                await ctx.clockify.tags.create({ name: "Before reinstall" });
                paused.release();
                await resume.ready;
              }
              await ctx.clockify.tags.create({ name: "After reinstall" });
            },
          },
        }),
        { db: store === "sqlite" ? sqlite() : undefined, now: () => 1000, fetch: dispatch },
      );
      const { installations, settings: saved } = app.stores;
      // A reinstall gets a new addonId (measured on developer.clockify.me, clockify-ts-sdk addon-token.json).
      const current = () => saved.load(ids.workspaceId, emulator.addonId);
      const update = () =>
        emulator.sendLifecycle("SETTINGS_UPDATED", {
          settings: [{ id: "days", name: "Days", value: 24 }],
        });
      expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
      const first = await current();
      const firstAddonId = emulator.addonId;
      const status = vi.spyOn(installations, "getStatus");
      const pending = update();
      try {
        await Promise.race([paused.ready, pending]);
        expect(dispatch).toHaveBeenCalledOnce();
        expect((await emulator.sendLifecycle("DELETED")).status).toBe(204);
        expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
      } finally {
        resume.release();
      }
      expect((await pending).status).toBe(401);
      expect(dispatch).toHaveBeenCalledOnce();
      expect(status).toHaveBeenLastCalledWith(ids.workspaceId, firstAddonId, first?.generation);
      expect(emulator.addonId).not.toBe(firstAddonId);
      const replacement = await current();
      expect(replacement?.generation).not.toBe(first?.generation);
      expect((await update()).status).toBe(204);
      expect(callbacks).toBe(2);
      expect(dispatch).toHaveBeenCalledTimes(2);
      expect(status).toHaveBeenLastCalledWith(
        ids.workspaceId,
        emulator.addonId,
        replacement?.generation,
      );
    },
  );

  it("drops a hosted settings callback if reinstall occurs during client creation", async () => {
    const callback = vi.fn(handler);
    const { app, emulator } = await emulate(
      defineAddon({
        ...base,
        store,
        settings: hostedSettings({ handler }),
        onSettingsUpdated: { uses: ["workspaces.get"], handler: callback },
      }),
      { db: store === "sqlite" ? sqlite() : undefined, now: () => 1000 },
    );
    const change = () =>
      emulator.sendLifecycle("SETTINGS_UPDATED", {
        settings: [{ id: "days", name: "Days", value: 24 }],
      });
    expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
    const { installations } = app.stores;
    const load = installations.load;
    vi.spyOn(installations, "load").mockImplementationOnce(async (...ids) => {
      const previous = await load(...ids);
      expect((await emulator.sendLifecycle("DELETED")).status).toBe(204);
      expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
      return previous;
    });
    expect((await change()).status).toBe(409);
    expect(callback).not.toHaveBeenCalled();
    expect((await change()).status).toBe(204);
    expect(callback).toHaveBeenCalledOnce();
    expect((await emulator.sendLifecycle("DELETED")).status).toBe(204);
    expect((await change()).status).toBe(401);
    expect(callback).toHaveBeenCalledOnce();
  });

  it.each(["before", "after"] as const)(
    "rejects a settings update paused %s saving across reinstall",
    async (side) => {
      const callback = vi.fn(handler);
      const { app, emulator, ids } = await emulate(
        defineAddon({ ...base, store, settings, onSettingsUpdated: callback }),
        {
          db: store === "sqlite" ? sqlite() : undefined,
          now: () => 1000,
        },
      );
      const saved = app.stores.settings;
      const read = () => saved.load(ids.workspaceId, emulator.addonId);
      expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
      const first = await read();
      const paused = latch(),
        resume = latch();
      const write = saved.save;
      vi.spyOn(saved, "save").mockImplementationOnce(async (input) => {
        const accepted = side === "after" ? await write(input) : undefined;
        paused.release();
        await resume.ready;
        return accepted ?? write(input);
      });
      const change = () =>
        emulator.sendLifecycle("SETTINGS_UPDATED", {
          settings: [{ id: "days", name: "Days", value: 24 }],
        });
      const pending = change();
      try {
        await Promise.race([paused.ready, pending]);
        expect((await emulator.sendLifecycle("DELETED")).status).toBe(204);
        expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
      } finally {
        resume.release();
      }
      // The reinstall has a new addonId, so a save paused before it lands belongs to a deleted installation (401);
      // one already saved loses the race to the new installation's generation (409).
      expect((await pending).status).toBe(side === "before" ? 401 : 409);
      expect(callback).not.toHaveBeenCalled();
      const current = await read();
      expect(current).toMatchObject({ revision: 1, values: defaults });
      expect(current?.generation).not.toBe(first?.generation);
      expect((await change()).status).toBe(204);
      expect(callback).toHaveBeenCalledOnce();
      expect(await read()).toEqual({
        generation: current?.generation,
        revision: 2,
        values: { ...defaults, days: 24 },
      });
    },
  );

  it("persists settings changes while preserving defaults and honors lifecycle status", async () => {
    const values: Values[] = [];
    const addon = defineAddon({
      ...base,
      store,
      settings,
      onInstalled: (ctx) => {
        values.push(ctx.settings);
      },
      onSettingsUpdated: (ctx) => {
        values.push(ctx.settings);
      },
      webhooks: [
        webhook({
          events: "EXPENSE_UPDATED",
          handler: (ctx) => {
            expectTypeOf(ctx.payload.id).toBeString();
          },
        }),
      ],
    });
    const { emulator, ids, app } = await emulate(addon, {
      db: store === "sqlite" ? sqlite() : undefined,
    });
    const update = () =>
      emulator.sendLifecycle("SETTINGS_UPDATED", {
        settings: [{ id: "title", name: "Title", value: "Changed" }],
      });
    expect((await update()).status).toBe(401);
    expect((await emulator.sendLifecycle("STATUS_CHANGED", { status: "ACTIVE" })).status).toBe(401);
    await emulator.sendLifecycle("INSTALLED");
    expect((await update()).status).toBe(204);
    const current = await app.stores.settings.load(ids.workspaceId, ids.addonId);
    expect(
      (
        await app.stores.settings.save({
          ...ids,
          expectedGeneration: current!.generation,
          expectedRevision: 1,
          values: {},
        })
      ).ok,
    ).toBe(false);
    expect(values).toEqual([defaults, { ...defaults, title: "Changed" }]);
    expect(
      // The recorded shape: an expense update carries the whole expense.
      (
        await emulator.sendWebhook("EXPENSE_UPDATED", {
          id: "e",
          workspaceId: ids.workspaceId,
          userId: "u",
          projectId: "p",
          taskId: null,
          categoryId: "c",
          date: "2025-03-05T00:00:00Z",
          notes: "",
          quantity: 1,
          billable: true,
          fileId: "",
          fileUrl: "",
          total: 1,
        })
      ).status,
    ).toBe(204);
    await emulator.sendLifecycle("STATUS_CHANGED", { status: "INACTIVE" });
    expect(await app.stores.installations.getStatus(ids.workspaceId, ids.addonId)).toBe("INACTIVE");
    await emulator.sendLifecycle("DELETED");
    expect(await app.stores.settings.load(ids.workspaceId, ids.addonId)).toBeNull();
  });
});

describe("reinstall", () => {
  // Measured on developer.clockify.me (clockify-ts-sdk spec/evidence/recordings/addon-token.json): the INSTALLED
  // body and token carry no separate installation ID; a reinstall gets a new addonId for the same add-on user.
  it("ignores a late uninstall of the previous installation after a reinstall", async () => {
    const addon = defineAddon({ ...base });
    const real = (request: Request) => addon.fetchHandler(request);
    let hold = false;
    let held: Request | undefined;
    // Hold the first uninstall delivery, as a slow network would, and replay it after the reinstall.
    const delayed = {
      ...addon,
      fetchHandler: (request: Request) => {
        if (hold && !held) {
          held = request.clone();
          return Promise.resolve(new Response(null, { status: 204 }));
        }
        return real(request);
      },
    } as typeof addon;
    const { app, emulator, ids } = await emulate(delayed);
    const { installations } = app.stores;
    expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
    const first = emulator.addonId;
    hold = true;
    expect((await emulator.sendLifecycle("DELETED")).status).toBe(204);
    hold = false;
    expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
    expect(emulator.addonId).not.toBe(first);
    expect(await installations.getStatus(ids.workspaceId, emulator.addonId)).toBe("ACTIVE");
    expect(held).toBeDefined();
    expect((await real(held!)).status).toBeLessThan(500);
    expect(await installations.getStatus(ids.workspaceId, emulator.addonId)).toBe("ACTIVE");
    expect((await installations.load(ids.workspaceId, emulator.addonId))?.addonId).toBe(
      emulator.addonId,
    );
    expect(await installations.load(ids.workspaceId, first)).toBeNull();
  });
});

describe("durable jobs", () => {
  it("refuses memory storage, incompatible stores, and migrations without a database", async () => {
    const jobs = { sync: preset({ id: "sync", run: () => true }) };
    await expect(defineAddon({ ...base, store: "memory", jobs }).compile()).rejects.toThrow(
      "Jobs require SQL storage",
    );
    await expect(
      defineAddon({ ...base, jobs }).instantiate({ parentOrigin, store: "memory" }),
    ).rejects.toThrow("Jobs require SQL storage");
    await expect(
      defineAddon({ ...base, store: "d1" }).instantiate({ parentOrigin, db: sqlite() }),
    ).rejects.toThrow(/match the database/);
    await expect(
      defineAddon({ ...base, store: "postgres" }).instantiate({ parentOrigin }),
    ).rejects.toThrow(/postgres database/);
    await expect(
      defineAddon({
        ...base,
        migrations: [{ version: 1, statements: ["SELECT 1"] }],
      }).instantiate({ parentOrigin }),
    ).rejects.toThrow(/SQL storage/);
    await expect(
      defineAddon(base).instantiate({ parentOrigin, webhookLeaseMs: 0 }),
    ).rejects.toThrow(/positive/);
  });

  it("initializes a supplied store collection and keeps its custom implementations", async () => {
    const stores = createClockifyStores(sqlite());
    const save = vi.spyOn(stores.installations, "save");
    const { emulator, app } = await emulate(defineAddon(base), { stores });
    expect(app.stores).toBe(stores);
    expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
    expect(save).toHaveBeenCalledOnce();
  });

  it("refuses mismatched job IDs and validates open states after concurrency overrides", async () => {
    await expect(
      defineAddon({ ...base, jobs: [job({ run: () => true })] as never }).compile(),
    ).rejects.toThrow(/map keyed by name/);
    await expect(
      // @ts-expect-error Check the runtime guard for JavaScript callers too.
      defineAddon({ ...base, jobs: { publish: job({ id: "send", run: () => true }) } }).compile(),
    ).rejects.toThrow(/match its name publish/);
    const named = { ...STANDARD_JOB_STATES, oneOpenPerWorkspace: { job: "send" } } as const;
    await expect(
      // @ts-expect-error The slot still names another job when concurrency is omitted.
      defineAddon({ ...base, jobs: { publish: named } }).compile(),
    ).rejects.toThrow(/oneOpenPerWorkspace/);
    await expect(defineAddon({ ...base, jobs: { send: named } }).compile()).resolves.toBeDefined();
    const states = { ...STANDARD_JOB_STATES, open: ["idle", "interrupted"] };
    for (const concurrency of ["one-per-workspace", "one-per-job"] as const)
      await expect(
        defineAddon({
          ...base,
          jobs: { publish: job({ states, concurrency, run: () => true }) },
        }).compile(),
      ).rejects.toThrow(/running state open/);
  });

  it("applies workspace and named-job slots uniformly across single and multi-stage machines", async () => {
    const states = {
      ...STANDARD_JOB_STATES,
      kinds: { prepare: STANDARD_JOB_STATES.kinds.run, review: STANDARD_JOB_STATES.kinds.run },
    };
    const wait = latch();
    let jobs!: AddonJobs;
    const run = () => wait.ready;
    const addon = defineAddon({
      ...base,
      onInstalled(ctx) {
        jobs = ctx.jobs;
      },
      jobs: {
        global: job({ concurrency: "one-per-workspace", run }),
        globalStages: job({ states, concurrency: "one-per-workspace", run }),
        import: job({ states, concurrency: "one-per-job", run }),
        export: job({ concurrency: "one-per-job", run }),
      },
    });
    const { emulator } = await emulate(addon, { db: sqlite() });
    await emulator.sendLifecycle("INSTALLED");
    const completions: Promise<unknown>[] = [];
    const start = async (name: string, kind?: string) => {
      const admitted = await jobs.start(name, { kind });
      if (admitted.status === "started") completions.push(admitted.completion);
      return admitted;
    };
    try {
      expect(await start("globalStages", "prepare")).toMatchObject({ status: "started" });
      expect(await start("global")).toMatchObject({ reason: "open-subject-exists" });
      expect(await start("import", "prepare")).toMatchObject({ status: "started" });
      expect(await start("import", "review")).toMatchObject({ reason: "open-subject-exists" });
      expect(await start("export")).toMatchObject({ status: "started" });
    } finally {
      wait.release();
      await Promise.all(completions);
    }
  });

  it("reports the error of a failed job to onError and keeps it out of the receipt", async () => {
    let jobs!: AddonJobs;
    const onError = vi.fn();
    const addon = defineAddon({
      ...base,
      onInstalled(ctx) {
        jobs = ctx.jobs;
      },
      jobs: {
        publish: job({
          run() {
            throw new Error("private provider text");
          },
        }),
      },
    });
    const { emulator } = await emulate(addon, { db: sqlite(), onError });
    await emulator.sendLifecycle("INSTALLED");
    const start = await jobs.start("publish");
    if (start.status !== "started") throw Error(start.reason);
    expect(await start.completion).toMatchObject({ status: "failed", error: "The job failed." });
    expect(onError.mock.calls).toEqual([
      [
        expect.objectContaining({ message: "private provider text" }),
        { source: "job", job: "publish", workspaceId: emulator.workspaceId },
      ],
    ]);
  });

  it.each(["onError", "stderr"] as const)(
    "reports stored credentials that the token codec cannot read through %s",
    async (reporter) => {
      const db = sqlite();
      const codec = async () =>
        createClockifyAesGcmTokenCodec(
          await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
            "encrypt",
            "decrypt",
          ]),
        );
      const saved = await emulate(defineAddon({ ...base, store: "sqlite" }), {
        db,
        codec: await codec(),
      });
      await saved.emulator.sendLifecycle("INSTALLED");
      await saved.app.shutdown();
      const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
      onTestFinished(() => stderr.mockRestore());
      const onError = vi.fn();
      const { app } = await emulate(defineAddon({ ...base, store: "sqlite" }), {
        db,
        codec: await codec(),
        ...(reporter === "onError" && { onError }),
      });
      const { workspaceId, addonId } = saved.ids;
      expect(await app.stores.installations.load(workspaceId, addonId)).toBeNull();
      const message = `Cannot read the stored credentials of workspace ${workspaceId} with the configured token codec. Put back the key that saved them. To change a key, start with both: the new one in ADDON_KEY_NEW, or createRotatingClockifyTokenCodec(newCodec, oldCodec).`;
      if (reporter === "onError") {
        expect(onError.mock.calls).toEqual([
          [expect.objectContaining({ name: "AddonStorageError", message }), { source: "storage" }],
        ]);
        expect(stderr).not.toHaveBeenCalled();
      } else
        expect(stderr.mock.calls).toEqual([
          [expect.stringMatching(/^\[clockify-addon\] storage: (.+) Caused by: .+$/)],
        ]);
      if (reporter === "stderr") expect(stderr.mock.calls[0][0]).toContain(message);
    },
  );

  it("writes each handler, job and health failure once to stderr, redacted, without onError", async () => {
    const secret = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZGRvbiJ9.c2lnbmF0dXJl";
    let jobs!: AddonJobs;
    const addon = defineAddon({
      ...base,
      onInstalled(ctx) {
        jobs = ctx.jobs;
      },
      jobs: {
        publish: job({
          run() {
            throw new Error(`Job failed with ${secret}`);
          },
        }),
      },
      components: (component) => ({
        summary: component.sidebar({
          handler() {
            throw new Error(`Handler failed with ${secret}`);
          },
        }),
      }),
    });
    const db = sqlite();
    const { emulator } = await emulate(addon, { db });
    await emulator.sendLifecycle("INSTALLED");
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => stderr.mockRestore());
    expect((await emulator.sendComponent()).status).toBe(500);
    const start = await jobs.start("publish");
    if (start.status !== "started") throw Error(start.reason);
    expect(await start.completion).toMatchObject({ status: "failed" });
    vi.spyOn(db, "run").mockRejectedValueOnce(new Error("database unavailable"));
    expect((await addon.fetchHandler(new Request(base.baseUrl + "/healthz"))).status).toBe(503);
    expect(stderr.mock.calls).toEqual([
      [expect.stringMatching(/^\[clockify-addon\] router GET \/\S+: \[redacted\]$/)],
      [`[clockify-addon] job publish in workspace ${emulator.workspaceId}: [redacted]`],
      ["[clockify-addon] health GET /healthz: database unavailable"],
    ]);
  });

  it("passes a handler error to onError redacted, and keeps the words headers and body", async () => {
    const secret = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZGRvbiJ9.c2lnbmF0dXJl";
    const onError = vi.fn();
    const failure = new Error("invalid headers or body", { cause: new Error(`with ${secret}`) });
    const addon = defineAddon({
      ...base,
      components: (component) => ({
        summary: component.sidebar({
          handler() {
            throw failure;
          },
        }),
      }),
    });
    const { emulator } = await emulate(addon, { onError });
    await emulator.sendLifecycle("INSTALLED");
    expect((await emulator.sendComponent()).status).toBe(500);
    expect(onError.mock.calls.map(([{ message, cause }]) => [message, cause.message])).toEqual([
      ["invalid headers or body", "[redacted]"],
    ]);
  });

  it("uses public subject and stage names throughout a job context and its row read-back", async () => {
    let jobs!: AddonJobs;
    const addon = defineAddon({
      ...base,
      onInstalled(ctx) {
        jobs = ctx.jobs;
      },
      jobs: {
        publish: job({
          async run(ctx) {
            const { store, subjectId, subject } = ctx;
            const saved = await store.getSubject(subjectId);
            const receipt = await store.getReceipt(ctx.receiptId);
            const processed = await ctx.processRow({
              marker: "item",
              rowKey: "row",
              send: () => ({ status: "possibly-committed", cause: "io" }),
              readBack: (_marker, row) => ({ status: "found", value: row.subjectId }),
            });
            const row = await store.getRow(subjectId, "row");
            const created = await store.createSubject({
              id: "draft",
              kind: ctx.kind,
              workspaceId: ctx.workspaceId,
              addonId: ctx.addonId,
            });
            if (!created.ok) throw Error(created.reason);
            const stale = await store.moveSubject({
              subjectId,
              expectedGeneration: crypto.randomUUID(),
              expectedOwner: ctx.owner,
              expectedRevision: subject.revision,
              from: "running",
              to: "interrupted",
            });
            const draft = created.subject;
            return {
              created,
              stale,
              acquired: await store.leaseAcquire(draft, "draft-worker"),
              renewed: await store.leaseRenew("draft", "draft-worker"),
              released: await store.leaseRelease(draft, "draft-worker"),
              subject,
              saved,
              receipt,
              processed,
              row,
              holder: await store.leaseHolder(subjectId),
            };
          },
        }),
      },
    });
    const { app, emulator } = await emulate(addon, { db: sqlite() });
    await emulator.sendLifecycle("INSTALLED");
    const start = await jobs.start("publish", { subjectId: "public" });
    if (start.status !== "started") throw Error(start.reason);
    const subject = { id: "public", kind: "run", runningOwner: start.owner };
    const row = { subjectId: "public", status: "created", targetId: "public" };
    expect(await start.completion).toMatchObject({
      status: "succeeded",
      result: {
        created: { ok: true, subject: { id: "draft", kind: "run" } },
        stale: { ok: false, reason: "conflict" },
        acquired: { ok: true },
        renewed: { ok: true },
        released: { ok: true },
        subject,
        saved: subject,
        receipt: { subjectId: "public", kind: "run" },
        row,
        processed: row,
        holder: start.owner,
      },
    });
    await app.jobs.repairInterrupted();
    expect(await jobs.status("draft")).toMatchObject({ id: "draft", revision: 0 });
    expect(
      await jobs.start("publish", { subjectId: "public", expectedGeneration: crypto.randomUUID() }),
    ).toMatchObject({ reason: "conflict" });
  });

  it("sleeps on the add-on clock and lists a subject's rows to any handler", async () => {
    let jobs!: AddonJobs;
    let time = Date.now();
    const addon = defineAddon({
      ...base,
      onInstalled(ctx) {
        jobs = ctx.jobs;
      },
      jobs: {
        publish: job({
          async run(ctx) {
            for (const key of ["b", "a"])
              await ctx.processRow({
                rowKey: key,
                marker: key,
                send: () => ({ status: "created", targetId: `id-${key}` }),
              });
            const before = time;
            const slept = ctx.sleep(60_000);
            time += 60_000;
            await slept;
            await expect(ctx.sleep(-1)).rejects.toThrow(RangeError);
            const listed = await ctx.store.listRows(ctx.subjectId, { limit: 1 });
            return { waited: time - before, listed: listed.map((row) => row.subjectId) };
          },
        }),
      },
    });
    const { emulator } = await emulate(addon, { db: sqlite(), now: () => time });
    await emulator.sendLifecycle("INSTALLED");
    const start = await jobs.start("publish", { subjectId: "public" });
    if (start.status !== "started") throw Error(start.reason);
    expect(await start.completion).toMatchObject({
      status: "succeeded",
      result: { waited: 60_000, listed: ["public"] },
    });
    expect(
      (await jobs.rows("public")).map((row) => [row.subjectId, row.rowKey, row.status]),
    ).toEqual([
      ["public", "a", "created"],
      ["public", "b", "created"],
    ]);
    expect(await jobs.rows("public", { after: "a" })).toMatchObject([{ rowKey: "b" }]);
    expect(await jobs.rows("unknown")).toEqual([]);
  });

  it.each([1, 2])(
    "preserves existing jobs when %i managed subjects need one slot",
    async (count) => {
      const db = sqlite();
      await migrate(db, {
        namespace: CLOCKIFY_JOBS_NAMESPACE,
        migrations: CLOCKIFY_JOB_MIGRATIONS.slice(0, 1),
      });
      const ids = { workspaceId: "w", addonId: "a" };
      const names = ["sync", "publish"].slice(0, count);
      const states = { ...STANDARD_JOB_STATES, open: ["idle", "running", "interrupted"] };
      const build = (concurrency: "one-per-workspace" | "one-per-job") => {
        const spec = job({ states, concurrency, run: () => true });
        return defineAddon({ ...base, jobs: { sync: spec, publish: spec } }).instantiate({
          db,
          parentOrigin,
        });
      };
      await db.run(
        sql(`INSERT INTO clockify_installations
      (workspace_id,addon_id,addon_user_id,as_user,api_url,auth_token,installed_at,updated_at)
      VALUES ('w','a','u','u','test','test',1,1)`),
      );
      for (const name of names) {
        const kind = JSON.stringify([name, "run"]);
        await db.run(
          sql(
            `INSERT INTO clockify_job_subjects VALUES
        (?,'w','a',?,'interrupted',2,NULL,?,'{}',1,1)`,
            [JSON.stringify(["w", "a", name]), kind, JSON.stringify(["w", "a", kind])],
          ),
        );
      }
      if (count === 2)
        await expect(build("one-per-workspace")).rejects.toThrow(/same open job slot/);
      const app = await build(count === 1 ? "one-per-workspace" : "one-per-job");
      try {
        const jobs = app.jobs.forInstallation(ids, async () => {
          throw Error("No new admission expected.");
        });
        await app.jobs.repairInterrupted();
        const generations = new Set();
        for (const name of names) {
          const subject = await jobs.status(name);
          expect(subject).toMatchObject({ id: name, revision: 2, state: "interrupted" });
          generations.add(subject?.generation);
        }
        expect(generations.size).toBe(count);
        expect(await jobs.start("publish")).toMatchObject({ reason: "open-subject-exists" });
      } finally {
        await app.shutdown();
      }
    },
  );

  it("rekeys every page on upgrades, downgrades and retries after a concurrent change", async () => {
    const db = sqlite();
    const states = { ...STANDARD_JOB_STATES, open: ["idle", "running", "succeeded"] };
    const build = (concurrency: "parallel" | "one-per-workspace" | "one-per-job") =>
      defineAddon({
        ...base,
        jobs: { sync: job({ states, concurrency, run: () => true }) },
      }).instantiate({ db, parentOrigin });
    await migrate(db, {
      namespace: CLOCKIFY_JOBS_NAMESPACE,
      migrations: CLOCKIFY_JOB_MIGRATIONS.slice(0, 1),
    });
    const kind = JSON.stringify(["sync", "run"]);
    const workspaces = Array.from({ length: 131 }, (_, i) => String(i).padStart(3, "0"));
    const id = (w: string) => JSON.stringify([w, "a", "first"]);
    await db.atomic(
      workspaces.map((w) =>
        sql(
          `INSERT INTO clockify_installations
       (workspace_id,addon_id,addon_user_id,as_user,api_url,auth_token,installed_at,updated_at)
       VALUES (?,'a','u','u','test','test',1,1)`,
          [w],
        ),
      ),
    );
    await db.atomic(
      workspaces.map((w) =>
        sql(
          "INSERT INTO clockify_job_subjects VALUES (?,?,'a',?,'succeeded',2,NULL,NULL,'{}',1,1)",
          [id(w), w, kind],
        ),
      ),
    );
    const upgraded = await build("one-per-workspace");
    await upgraded.shutdown();
    const check = async (policy: "parallel" | "one-per-workspace" | "one-per-job") => {
      const rows = await db.run(sql("SELECT open_key FROM clockify_job_subjects ORDER BY id"));
      expect(rows.map((row) => row.open_key)).toEqual(
        workspaces.map((w) =>
          policy === "parallel"
            ? null
            : JSON.stringify(policy === "one-per-job" ? [w, "a", "job", "sync"] : [w, "a"]),
        ),
      );
    };
    await check("one-per-workspace");
    await db.run(
      sql(`UPDATE clockify_job_subjects SET creation =
      CASE WHEN workspace_id < '064' THEN 'store' WHEN workspace_id < '130' THEN 'admission' ELSE 'legacy' END`),
    );
    for (const policy of [
      "one-per-job",
      "parallel",
      "one-per-workspace",
      "parallel",
      "one-per-job",
      "one-per-workspace",
    ] as const) {
      const app = await build(policy);
      try {
        await check(policy);
        if (policy !== "parallel") {
          const jobs = app.jobs.forInstallation({ workspaceId: "129", addonId: "a" }, async () => {
            throw Error("unexpected admission");
          });
          expect(await jobs.start("sync")).toMatchObject({ reason: "open-subject-exists" });
        }
      } finally {
        await app.shutdown();
      }
    }
    const atomic = db.atomic;
    for (const target of ["parallel", "one-per-job"] as const) {
      let changed = false;
      const updates = vi.spyOn(db, "atomic").mockImplementation(async (batch) => {
        if (
          !changed &&
          batch.some(
            (q) => q.sql.includes("UPDATE clockify_job_subjects") && q.params.includes(id("129")),
          )
        ) {
          changed = true;
          const field =
            target === "parallel" ? "revision = revision + 1" : "open_key = 'concurrent'";
          await db.run(sql(`UPDATE clockify_job_subjects SET ${field} WHERE id = ?`, [id("129")]));
        }
        return atomic(batch);
      });
      try {
        await expect(build(target)).rejects.toThrow(/changed.*slot/i);
        expect(changed).toBe(true);
      } finally {
        updates.mockRestore();
      }
      if (target === "one-per-job")
        expect(
          await db.run(sql("SELECT open_key FROM clockify_job_subjects WHERE id = ?", [id("129")])),
        ).toEqual([{ open_key: "concurrent" }]);
      await (await build(target)).shutdown();
      await check(target);
    }
    await (await build("parallel")).shutdown();
    await db.run(
      sql("UPDATE clockify_job_subjects SET state = 'retired' WHERE id = ?", [id("130")]),
    );
    await expect(build("one-per-job")).rejects.toThrow(
      /unknown stage or state: job sync of workspace \S+ is in the state retired, .*Start the version that has it/,
    );
    await db.run(
      sql("UPDATE clockify_job_subjects SET state = 'succeeded' WHERE id = ?", [id("130")]),
    );
    await (await build("parallel")).shutdown();
    await check("parallel");
    await db.run(
      sql(`UPDATE clockify_job_subjects SET workspace_id = '000' WHERE workspace_id = '130'`),
    );
    await expect(build("one-per-workspace")).rejects.toThrow(/same open job slot/);
    await (await build("parallel")).shutdown();
    await check("parallel");
  });

  it("keeps a save-only slot through a stage change and restart until save closes", async () => {
    const db = sqlite();
    const gate = latch();
    let jobs!: AddonJobs;
    const states = defineJobStates({
      states: ["ready", "fetching", "review", "saving", "done"],
      initial: "ready",
      open: ["saving"],
      oneOpenPerWorkspace: ["save"],
      moves: {
        ready: ["fetching"],
        fetching: ["ready", "review"],
        review: ["saving"],
        saving: ["review", "done"],
        done: [],
      },
      kinds: {
        fetch: {
          from: ["ready"],
          running: "fetching",
          succeeded: "review",
          failed: "ready",
          interrupted: "ready",
        },
        save: {
          from: ["review"],
          running: "saving",
          succeeded: "done",
          failed: "review",
          interrupted: "review",
        },
      },
    });
    const addon = defineAddon({
      ...base,
      onInstalled(ctx) {
        jobs = ctx.jobs;
      },
      jobs: {
        sync: job({
          states,
          run: async (ctx) => {
            if (ctx.kind === "save") await gate.ready;
            return ctx.subject.kind;
          },
        }),
      },
    });
    const { emulator, ids } = await emulate(addon, { db });
    await emulator.sendLifecycle("INSTALLED");
    expect(await jobs.start("sync", { subjectId: "one", kind: "save" })).toMatchObject({
      reason: "invalid-state",
    });
    expect(await jobs.status("one")).toBeUndefined();
    for (const subjectId of ["one", "two"]) {
      const first = await jobs.start("sync", { subjectId, kind: "fetch" });
      if (first.status !== "started") throw Error(first.reason);
      expect(await first.completion).toMatchObject({ status: "succeeded", result: "fetch" });
    }
    const active = await jobs.start("sync", { subjectId: "one", kind: "save" });
    if (active.status !== "started") throw Error(active.reason);
    const next = { subjectId: "two", kind: "save" };
    try {
      expect(await jobs.status("one")).toMatchObject({ state: "saving", kind: "save" });
      expect(await jobs.start("sync", next)).toMatchObject({ reason: "open-subject-exists" });
      expect(await jobs.status("two")).toMatchObject({ state: "review", kind: "fetch" });
      await db.run(
        sql("UPDATE clockify_job_subjects SET kind = ?, open_key = NULL WHERE running_owner = ?", [
          JSON.stringify(["sync", "fetch"]),
          active.owner,
        ]),
      );
      await db.run(
        sql("UPDATE clockify_job_receipts SET kind = 'retired' WHERE owner = ?", [active.owner]),
      );
      await expect(addon.instantiate({ db, parentOrigin })).rejects.toThrow(
        /unknown stage or state/,
      );
      await db.run(
        sql("UPDATE clockify_job_receipts SET kind = ? WHERE owner = ?", [
          JSON.stringify(["sync", "save"]),
          active.owner,
        ]),
      );
      const restarted = await addon.instantiate({ db, parentOrigin });
      try {
        const peer = restarted.jobs.forInstallation(ids, async () => {
          throw Error("unexpected admission");
        });
        expect(await peer.status("one")).toMatchObject({
          kind: "save",
          runningOwner: active.owner,
        });
        expect(await peer.start("sync", next)).toMatchObject({ reason: "open-subject-exists" });
      } finally {
        await restarted.shutdown();
      }
    } finally {
      gate.release();
      await active.completion;
    }
    expect(await active.completion).toMatchObject({ status: "succeeded", result: "save" });
    expect(await jobs.status("one")).toMatchObject({ state: "done", kind: "save" });
    const admitted = await jobs.start("sync", next);
    if (admitted.status !== "started") throw Error(admitted.reason);
    expect(await admitted.completion).toMatchObject({ status: "succeeded", result: "save" });
  });

  it("reports pending repair on managed reads and refuses admission during takeover", async () => {
    const db = sqlite();
    const gate = latch();
    let time = 100;
    const now = () => time;
    let jobs!: AddonJobs;
    const { emulator, ids } = await emulate(
      defineAddon({
        ...base,
        onInstalled(ctx) {
          jobs = ctx.jobs;
        },
        jobs: { sync: job({ run: () => gate.ready }) },
      }),
      { db, now, jobOptions: { autoRenew: false, leaseMs: 10 } },
    );
    await emulator.sendLifecycle("INSTALLED");
    const subjectId = "takeover";
    const start = await jobs.start("sync", { subjectId });
    if (start.status !== "started") throw Error(start.reason);
    const peer = createJobStore(db, { now });
    const key = JSON.stringify([ids.workspaceId, ids.addonId, subjectId]);
    try {
      const unavailable = Error("database unavailable");
      const failure = vi.spyOn(db, "run").mockRejectedValueOnce(unavailable);
      try {
        await expect(jobs.start("sync", { subjectId })).rejects.toBe(unavailable);
      } finally {
        failure.mockRestore();
      }
      time += 10;
      expect(await peer.leaseAcquire(key, "replacement")).toEqual({ ok: true });
      const repairing = await jobs.status(subjectId);
      expect(repairing).toMatchObject({ id: subjectId, state: "running", status: "repairing" });
      expect(repairing).not.toHaveProperty("runningOwner");
      expect(await jobs.start("sync", { subjectId })).toEqual({
        status: "refused",
        reason: "already-running",
        subjectId,
      });
      expect(await peer.leaseRelease(key, "replacement")).toEqual({ ok: true });
      expect(await jobs.status(subjectId)).toMatchObject({ state: "interrupted" });
    } finally {
      gate.release();
      await start.completion;
    }
  });

  it("recovers a legacy reservation and atomically rolls back a failed new admission", async () => {
    let jobs!: AddonJobs;
    const addon = defineAddon({
      ...base,
      onInstalled(ctx) {
        jobs = ctx.jobs;
      },
      jobs: {
        sync: job({ concurrency: "one-per-workspace", run: () => true }),
      },
    });
    const db = sqlite();
    const { app, emulator, ids } = await emulate(addon, { db });
    await emulator.sendLifecycle("INSTALLED");
    const key = [ids.workspaceId, ids.addonId];
    await db.run(
      sql(
        `INSERT INTO clockify_job_subjects
      (id,workspace_id,addon_id,kind,state,revision,open_key,data_json,created_at,updated_at,generation)
      VALUES (?,?,?,?,'idle',0,?,'{}',1,1,?)`,
        [
          JSON.stringify([...key, "lost"]),
          ...key,
          JSON.stringify(["sync", "run"]),
          JSON.stringify(key),
          crypto.randomUUID(),
        ],
      ),
    );
    expect(await jobs.start("sync")).toMatchObject({ reason: "open-subject-exists" });
    await app.jobs.repairInterrupted();
    expect(await jobs.status("lost")).toBeUndefined();
    const atomic = db.atomic;
    const failed = vi.spyOn(db, "atomic").mockImplementationOnce((queries) => {
      expect(queries.map((query) => query.sql.split(/\s+/)[2])).toEqual([
        "clockify_job_subjects",
        "clockify_job_leases",
        // The new receipt, then the deletion of the old ones.
        "clockify_job_receipts",
        "clockify_job_receipts",
      ]);
      return atomic([...queries, sql("UPDATE clockify_job_receipts SET status = 'invalid'")]);
    });
    await expect(jobs.start("sync", { subjectId: "restart" })).rejects.toThrow(/CHECK/);
    failed.mockRestore();
    expect(await jobs.status("restart")).toBeUndefined();
    const start = await jobs.start("sync");
    if (start.status !== "started") throw Error(start.reason);
    expect(await start.completion).toMatchObject({ status: "succeeded" });
  });

  it("leaves no idle subject on refused admission, so the next workspace job can start", async () => {
    const resume = latch();
    let jobs!: AddonJobs;
    const addon = defineAddon({
      ...base,
      jobs: {
        blocking: job({
          states: { ...STANDARD_JOB_STATES, open: ["running"] },
          run: () => resume.ready,
        }),
        publish: job({ concurrency: "one-per-workspace", run: () => true }),
      },
      onInstalled(ctx) {
        jobs = ctx.jobs;
      },
    });
    const { emulator, app } = await emulate(addon, {
      db: sqlite(),
      jobOptions: { maxConcurrentJobs: 1 },
    });
    await emulator.sendLifecycle("INSTALLED");
    const first = await jobs.start("blocking");
    if (first.status !== "started") throw new Error(first.reason);
    try {
      expect(await jobs.start("publish", { subjectId: "unavailable" })).toMatchObject({
        reason: "too-many-jobs",
      });
      expect(await jobs.status("unavailable")).toBeUndefined();
    } finally {
      resume.release();
      await first.completion;
    }
    expect(
      await jobs.start("publish", { subjectId: "conflict", expectedRevision: 10 }),
    ).toMatchObject({ reason: "conflict" });
    expect(await jobs.status("conflict")).toBeUndefined();
    const next = await jobs.start("publish");
    if (next.status !== "started") throw new Error(next.reason);
    expect(await next.completion).toMatchObject({ status: "succeeded" });
    await app.shutdown();
    expect(await jobs.start("publish", { subjectId: "stopped" })).toMatchObject({
      reason: "shutting-down",
    });
    expect(await jobs.status("stopped")).toBeUndefined();
  });

  it("waits out a rate-limited read in a job, checks its fence before each repeat and fails after the last wait", async () => {
    let jobs!: AddonJobs;
    let dropLease = false;
    const db = sqlite();
    const addon = defineAddon({
      ...base,
      onInstalled(ctx) {
        jobs = ctx.jobs;
      },
      jobs: (job) => ({
        read: job({
          id: "read",
          uses: ["workspaces.get"],
          async run(ctx) {
            await ctx.clockify.workspaces.get();
            return true;
          },
        }),
      }),
    });
    const { emulator } = await emulate(addon, {
      db,
      onError: vi.fn(),
      async fetch(input, init) {
        const response = await emulator.fetch(input, init);
        if (dropLease && response.status === 429)
          await db.run(sql("DELETE FROM clockify_job_leases"));
        return response;
      },
    });
    await emulator.sendLifecycle("INSTALLED");
    const run = async (subjectId: string, limited: number) => {
      emulator.inject({
        kind: "clockify-429",
        retryAfter: 0,
        remaining: limited,
        operation: "workspaces.get",
      });
      const before = emulator.requests.length;
      const started = await jobs.start("read", { subjectId });
      if (started.status !== "started") throw new Error(started.reason);
      const completion = await started.completion;
      const reads = emulator.requests
        .slice(before)
        .filter(({ action }) => action === "workspaces.get")
        .map(({ status }) => status);
      return { completion, reads };
    };
    expect(await run("once", 1)).toMatchObject({
      completion: { status: "succeeded", result: true },
      reads: [429, 200],
    });
    expect(await run("exhausted", policy.addon.waits + 1)).toMatchObject({
      completion: { status: "failed" },
      reads: Array<number>(policy.addon.waits + 1).fill(429),
    });
    dropLease = true;
    expect(await run("fenced", 1)).toMatchObject({
      completion: { status: "interrupted", reason: "lost-lease" },
      reads: [429],
    });
  });

  it.each([
    ["lost-lease", "DELETE FROM clockify_job_leases"],
    ["installation-removed", "UPDATE clockify_installations SET status = 'INACTIVE'"],
  ] as const)(
    "checks a job's ownership before each new request and ends the run when it is gone: %s",
    async (reason, ending) => {
      let jobs!: AddonJobs;
      let end = false;
      const db = sqlite();
      const addon = defineAddon({
        ...base,
        onInstalled(ctx) {
          jobs = ctx.jobs;
        },
        jobs: (job) => ({
          read: job({
            id: "read",
            uses: ["workspaces.get"],
            async run(ctx) {
              await ctx.clockify.workspaces.get();
              // A second request, such as a report repeated with hidden amounts, is a new dispatch.
              try {
                await ctx.clockify.workspaces.get();
              } catch {
                return "caught";
              }
              return "sent";
            },
          }),
        }),
      });
      const { emulator } = await emulate(addon, {
        db,
        onError: vi.fn(),
        async fetch(input, init) {
          const response = await emulator.fetch(input, init);
          if (end) await db.run(sql(ending));
          return response;
        },
      });
      await emulator.sendLifecycle("INSTALLED");
      const before = emulator.requests.length;
      end = true;
      const started = await jobs.start("read", { subjectId: "fenced" });
      if (started.status !== "started") throw new Error(started.reason);
      expect(await started.completion).toMatchObject({ status: "interrupted", reason });
      expect(
        emulator.requests.slice(before).filter(({ action }) => action === "workspaces.get"),
      ).toHaveLength(1);
    },
  );

  const askedInRow = {
    processRow: (ctx: AddonJobContext, row: number) =>
      ctx.processRow({
        rowKey: `row-${row}`,
        marker: `row-${row}`,
        send: () => ({ status: "created", value: { id: "sent" } }),
      }),
    fencedAtomic: (ctx: AddonJobContext) => ctx.fencedAtomic([sql("SELECT 1")]),
    fence: (ctx: AddonJobContext) => ctx.fence(),
    sleep: (ctx: AddonJobContext) => ctx.sleep(1),
  };
  it.each(
    (["processRow", "fencedAtomic", "fence", "sleep"] as const).flatMap((call) =>
      (["shutting-down", "installation-removed"] as const).map((reason) => [call, reason] as const),
    ),
  )(
    "ends a run as interrupted whose handler caught the refusal of ctx.%s: %s",
    async (call, reason) => {
      let jobs!: AddonJobs;
      const db = sqlite();
      const rows: string[] = [];
      const { emulator, app } = await emulate(
        defineAddon({
          ...base,
          onInstalled(ctx) {
            jobs = ctx.jobs;
          },
          jobs: (job) => ({
            rows: job({
              id: "rows",
              async run(ctx) {
                for (let row = 1; row <= 3; row++) {
                  if (row === 2) await stop();
                  try {
                    await askedInRow[call](ctx as never, row);
                    rows.push("done");
                  } catch (error) {
                    rows.push((error as Error).message);
                  }
                }
                return "every row had its turn";
              },
            }),
          }),
        }),
        { db, onError: vi.fn() },
      );
      const stop = async () => {
        if (reason === "shutting-down") void app.shutdown();
        else await db.run(sql("UPDATE clockify_installations SET status = 'INACTIVE'"));
      };
      await emulator.sendLifecycle("INSTALLED");
      const started = await jobs.start("rows", { subjectId: "rows" });
      if (started.status !== "started") throw new Error(started.reason);
      expect(await started.completion).toMatchObject({ status: "interrupted", reason });
      expect(rows).toEqual(["done", reason, reason]);
    },
  );

  it("repeats a rate-limited report read in a job by its operation's effect and sends a write once", async () => {
    let jobs!: AddonJobs;
    const addon = defineAddon({
      ...base,
      onInstalled(ctx) {
        jobs = ctx.jobs;
      },
      jobs: (job) => ({
        report: job({
          id: "report",
          uses: ["reports.detailed"],
          async run(ctx) {
            await ctx.clockify.reports.detailed({
              dateRangeStart: "2026-10-01T00:00:00.000Z",
              dateRangeEnd: "2026-10-30T23:59:59.999Z",
              timeZone: "UTC",
              amountShown: "HIDE_AMOUNT",
              detailedFilter: { page: 1, pageSize: 50 },
            });
            return true;
          },
        }),
        tag: job({
          id: "tag",
          uses: ["tags.create"],
          async run(ctx) {
            await ctx.clockify.tags.create({ name: "Audit" });
            return true;
          },
        }),
      }),
    });
    const { emulator } = await emulate(addon, { db: sqlite(), onError: vi.fn() });
    await emulator.sendLifecycle("INSTALLED");
    const run = async (id: "report" | "tag", operation: string) => {
      emulator.inject({ kind: "clockify-429", retryAfter: 0, remaining: 1, operation });
      const started = await jobs.start(id, { subjectId: id });
      if (started.status !== "started") throw new Error(started.reason);
      const completion = await started.completion;
      const statuses = emulator.requests
        .filter(({ action }) => action === operation)
        .map(({ status }) => status);
      return { completion, statuses };
    };
    expect(await run("report", "reports.detailed")).toMatchObject({
      completion: { status: "succeeded", result: true },
      statuses: [429, 200],
    });
    expect(await run("tag", "tags.create")).toMatchObject({
      completion: { status: "failed" },
      statuses: [429],
    });
  });

  it("binds a job's own scopes, enforces concurrency and checks its fence before each external write", async () => {
    const entered = latch(),
      resume = latch();
    let jobs!: AddonJobs;
    const addon = defineAddon({
      ...base,
      settings,
      onInstalled(ctx) {
        jobs = ctx.jobs;
      },
      jobs: (job) => ({
        publish: job({
          id: "publish",
          uses: ["tags.create"],
          concurrency: "one-per-workspace",
          async run(ctx) {
            expectTypeOf(ctx.settings).toEqualTypeOf<Values>();
            expectTypeOf(ctx.clockify).not.toHaveProperty("workspaces");
            expect(ctx.settings.days).toBe(7);
            if (ctx.subjectId === "first") {
              entered.release();
              await resume.ready;
            } else {
              await ctx.db.run(sql("DELETE FROM clockify_job_leases WHERE owner = ?", [ctx.owner]));
            }
            await ctx.clockify.tags.create({ name: "published" });
            return ctx.data;
          },
        }),
        refresh: job({ run: () => true }),
      }),
    });
    const db = sqlite();
    const { emulator, app } = await emulate(addon, { db });
    expect(app.manifest.scopes).toEqual(["TAG_WRITE"]);
    await emulator.sendLifecycle("INSTALLED");
    expect(await jobs.status("absent")).toBeUndefined();
    expect(await jobs.start("absent")).toMatchObject({ reason: "invalid-kind" });
    const first = await jobs.start("publish", { subjectId: "first", data: { work: 1 } });
    if (first.status !== "started") throw new Error(first.reason);
    await entered.ready;
    expect(await jobs.status("first")).toMatchObject({ state: "running", status: "running" });
    expect(await jobs.start("publish", { subjectId: "second" })).toMatchObject({
      reason: "open-subject-exists",
    });
    expect(await jobs.start("refresh", { subjectId: "first" })).toMatchObject({
      reason: "conflict",
    });
    expect(await jobs.start("publish", { kind: "refresh" })).toMatchObject({
      reason: "invalid-kind",
    });
    resume.release();
    expect(await first.completion).toMatchObject({ status: "succeeded", result: { work: 1 } });
    expect(await jobs.status("first")).toMatchObject({
      state: "succeeded",
      revision: 2,
      id: "first",
    });
    const second = await jobs.start("publish", { subjectId: "second" });
    if (second.status !== "started") throw new Error(second.reason);
    expect(await second.completion).toMatchObject({ status: "interrupted", reason: "lost-lease" });
    expect((await jobs.status("second"))?.state).toBe("interrupted");
    expect(emulator.requests.filter((row) => row.action === "tags.create")).toHaveLength(1);
    await emulator.sendLifecycle("DELETED");
    expect(await jobs.status("first")).toBeUndefined();
    expect(await jobs.start("refresh")).toMatchObject({ reason: "installation-removed" });
  });

  it("keeps identically named stages independent across custom workflows", async () => {
    const states = defineJobStates({
      states: ["planned", "working", "published", "blocked"],
      initial: "planned",
      open: ["planned", "working"],
      moves: {
        planned: ["working"],
        working: ["published", "blocked"],
        published: [],
        blocked: ["working"],
      },
      kinds: {
        run: {
          from: ["planned", "blocked"],
          running: "working",
          succeeded: "published",
          failed: "blocked",
          interrupted: "blocked",
        },
      },
    });
    const run = vi.fn(() => true);
    let jobs!: AddonJobs;
    const addon = defineAddon({
      ...base,
      jobs: {
        early: job({ states, kind: "run", concurrency: "one-per-workspace", run }),
        late: job({ states, kind: "run", run }),
        nightly: preset({ id: "nightly", run }),
      },
      onInstalled(ctx) {
        jobs = ctx.jobs;
      },
    });
    const { emulator } = await emulate(addon, { db: sqlite() });
    await emulator.sendLifecycle("INSTALLED");
    for (const name of ["early", "late", "nightly"]) {
      const admitted = await jobs.start(name, { subjectId: name, kind: "run" });
      if (admitted.status !== "started") throw new Error(admitted.reason);
      expect((await admitted.completion).status).toBe("succeeded");
      expect(await jobs.status(name)).toMatchObject({
        kind: "run",
        state: name === "nightly" ? "succeeded" : "published",
      });
    }
    expect(await jobs.start("late", { subjectId: "early" })).toMatchObject({ reason: "conflict" });
    expect(run).toHaveBeenCalledTimes(3);
  });

  it("combines the existing job preset, a multi-stage state machine and an application-provided run callback", async () => {
    const states = defineJobStates({
      ...STANDARD_JOB_STATES,
      kinds: {
        prepare: STANDARD_JOB_STATES.kinds.run,
        review: { ...STANDARD_JOB_STATES.kinds.run, from: ["succeeded"] },
      },
    });
    const steps: string[] = [];
    let jobs!: AddonJobs;
    const addon = defineAddon({
      ...base,
      jobs: {
        standard: preset({
          id: "standard",
          concurrency: "one-per-workspace",
          run: (ctx) => ctx.fence(),
        }),
        workflow: job({
          states,
          kind: "prepare",
          run: (ctx) => {
            steps.push(ctx.kind);
          },
        }),
        custom: STANDARD_JOB_STATES,
      },
      onInstalled(ctx) {
        jobs = ctx.jobs;
      },
    });
    const { emulator } = await emulate(addon, { db: sqlite() });
    await emulator.sendLifecycle("INSTALLED");
    const completed = async (name: string, options?: Parameters<AddonJobs["start"]>[1]) => {
      const result = await jobs.start(name, options);
      if (result.status !== "started") throw new Error(result.reason);
      expect(await result.completion).toMatchObject({ status: "succeeded" });
      return result.subjectId;
    };
    await completed("standard");
    const subjectId = await completed("workflow");
    expect(
      await jobs.start("workflow", { kind: "review", subjectId, expectedRevision: 1 }),
    ).toMatchObject({ reason: "conflict" });
    await completed("workflow", { kind: "review", subjectId, expectedRevision: 2 });
    expect((await jobs.status(subjectId))?.revision).toBe(4);
    await completed("custom", {
      run: (ctx) => {
        steps.push(ctx.kind);
      },
    });
    expect(steps).toEqual(["prepare", "review", "run"]);
  });
});
