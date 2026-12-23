import {
  buildInstalledPayload,
  createTestComponentRequest,
  createTestLifecycleRequest,
  createTestWebhookRequest,
  generateTestKeys,
  signTestToken,
} from "../src/testing";
import { describe, it, expect, vi } from "vitest";
import {
  ClockifyAddon,
  ClockifySignatureParser,
  ClockifyManifest,
  generated,
  type ClockifyWorkspaceRole,
} from "../src";

describe("Clockify dispatch through handle()", () => {
  const base = () =>
    ClockifyManifest.v1_4Builder()
      .key("k")
      .name("n")
      .baseUrl("https://example.com/addon")
      .requireBasicPlan()
      .build();

  it("routes component (GET), webhook (POST), lifecycle (POST) to their own handlers", async () => {
    const addon = new ClockifyAddon(base());

    const component = generated.v1_4
      .ClockifyComponentBuilder()
      .type("sidebar")
      .allowAdmins()
      .path("/ui")
      .label("UI")
      .build();
    addon.registerComponent(component, () => ({ status: 200, body: "component-body" }));

    const webhook = generated.v1_4
      .ClockifyWebhookBuilder()
      .event("NEW_PROJECT")
      .path("/hooks/np")
      .build();
    addon.registerWebhook(webhook, () => ({ status: 200, body: "webhook-body" }));

    const lifecycle = generated.v1_4
      .ClockifyLifecycleEventBuilder()
      .path("/lc/install")
      .onInstalled()
      .build();
    addon.registerLifecycleEvent(lifecycle, () => ({ status: 200, body: "lifecycle-body" }));

    const c = await addon.handle({ method: "GET", path: "/ui", headers: {} });
    expect(c.status).toBe(200);
    expect(c.body).toBe("component-body");

    const w = await addon.handle({ method: "POST", path: "/hooks/np", headers: {} });
    expect(w.status).toBe(200);
    expect(w.body).toBe("webhook-body");

    const l = await addon.handle({ method: "POST", path: "/lc/install", headers: {} });
    expect(l.status).toBe(200);
    expect(l.body).toBe("lifecycle-body");

    const wrong = await addon.handle({ method: "POST", path: "/ui", headers: {} });
    expect(wrong.status).toBe(405);
  });
});

describe("verified endpoint registration", () => {
  const base = {
    schemaVersion: "1.4",
    key: "test",
    name: "Test",
    baseUrl: "https://example.test",
    minimalSubscriptionPlan: "BASIC",
  } as const;
  it("matches component roles and lifecycle payloads with signed installation claims", async () => {
    const keys = await generateTestKeys();
    const parser = new ClockifySignatureParser(base.key, keys.publicKey);
    const payload = buildInstalledPayload();
    const { workspaceId, addonId } = payload;
    const sign = (claims: object) =>
      signTestToken(keys.privateKey, base.key, { workspaceId, addonId, ...claims });
    const [token, pageToken] = [await sign({}), await sign({ workspaceRole: "ADMIN" })];
    const addon = new ClockifyAddon({ ...base });
    const roles: ClockifyWorkspaceRole[] = ["ADMIN"];
    const component = {
      type: "sidebar",
      label: "Panel",
      accessLevel: "EVERYONE",
      path: "/ui",
    } as const;
    addon.registerVerifiedComponent(
      component,
      { parser, requiredRoles: roles },
      (_req, claims) => ({ body: claims.workspaceRole }),
    );
    roles.length = 0;
    expect((await addon.handle(createTestComponentRequest(pageToken, { path: "/ui" }))).body).toBe(
      "ADMIN",
    );
    addon.registerVerifiedComponent(
      { ...component, path: "/owner" },
      { parser, requiredRoles: ["OWNER"] },
      () => ({}),
    );
    expect(
      await addon.handle(createTestComponentRequest(pageToken, { path: "/owner" })),
    ).toMatchObject({
      status: 403,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
    addon.registerVerifiedInstalledLifecycle("/installed", { parser }, (_req, body, claims) => ({
      body: [body.workspaceId, claims.workspaceId],
    }));
    expect(
      (await addon.handle(createTestLifecycleRequest(token, payload, { path: "/installed" }))).body,
    ).toEqual([payload.workspaceId, payload.workspaceId]);
    expect(
      (
        await addon.handle(
          createTestLifecycleRequest(
            token,
            { ...payload, workspaceId: "other" },
            { path: "/installed" },
          ),
        )
      ).status,
    ).toBe(401);
    addon.registerVerifiedLifecycle(
      { type: "STATUS_CHANGED", path: "/status" },
      { parser },
      (_req, body) => ({ body: body.status }),
    );
    expect(
      (await addon.handle(createTestLifecycleRequest(token, payload, { path: "/status" }))).status,
    ).toBe(401);
    expect(
      (
        await addon.handle(
          createTestLifecycleRequest(token, { ...payload, status: "ACTIVE" }, { path: "/status" }),
        )
      ).body,
    ).toBe("ACTIVE");
  });
  it("derives the webhook event and path for all three stored-token sources", async () => {
    const keys = await generateTestKeys();
    const parser = new ClockifySignatureParser(base.key, keys.publicKey);
    const payload = buildInstalledPayload();
    const token = await signTestToken(keys.privateKey, base.key, {
      workspaceId: payload.workspaceId,
      addonId: payload.addonId,
    });
    const store = {
      load: vi.fn(async () => ({
        ...payload,
        installedAt: 1,
        webhooks: [
          {
            path: "https://addon.example/base/store",
            webhookType: "ADDON" as const,
            authToken: token,
          },
        ],
      })),
    };
    const addon = new ClockifyAddon({ ...base });
    for (const [path, options] of [
      ["/fixed", { expectedWebhookAuthToken: token }],
      ["/lookup", { getExpectedWebhookAuthToken: () => token }],
      ["/store", { installationStore: store, baseUrl: "https://addon.example/base" }],
    ] as const) {
      addon.registerVerifiedWebhook(
        { event: "NEW_PROJECT", path },
        { parser, ...options },
        (_req, _claims, ctx) => ({ body: ctx.eventType }),
      );
      expect(
        (await addon.handle(createTestWebhookRequest(token, "NEW_TASK", {}, { path }))).status,
      ).toBe(401);
      expect(
        (await addon.handle(createTestWebhookRequest(token, "NEW_PROJECT", {}, { path }))).body,
      ).toBe("NEW_PROJECT");
    }
    expect(store.load).toHaveBeenCalledExactlyOnceWith(payload.workspaceId, payload.addonId);
    for (const invalid of [
      {},
      { expectedWebhookAuthToken: " " },
      { installationStore: store, expectedWebhookAuthToken: token },
      { installationStore: store, getExpectedWebhookAuthToken: () => token },
    ]) {
      expect(() =>
        addon.registerVerifiedWebhook(
          { event: "NEW_PROJECT", path: "/invalid" },
          { parser, ...invalid } as never,
          () => ({}),
        ),
      ).toThrow();
    }
    expect(addon.getRegisteredRequests().some((req) => req.path === "/invalid")).toBe(false);
  });
  it("reports readiness, details and failed checks with no-store responses", async () => {
    const onError = vi.fn();
    const addon = new ClockifyAddon({ ...base }, undefined, { onError });
    const failure = new Error("internal");
    addon.registerHealthEndpoint();
    addon.registerHealthEndpoint("/ready", async () => ({ ok: false, details: { db: "offline" } }));
    addon.registerHealthEndpoint("/failed", () => {
      throw failure;
    });
    for (const [path, status, body] of [
      ["/healthz", 200, { status: "ok" }],
      ["/ready", 503, { status: "unavailable", details: { db: "offline" } }],
      ["/failed", 503, { status: "unavailable" }],
    ] as const) {
      expect(await addon.handle({ method: "GET", path, headers: {} })).toMatchObject({
        status,
        body,
        headers: { "cache-control": "no-store" },
      });
    }
    expect(onError.mock.calls).toEqual([
      [failure, { source: "health", request: expect.objectContaining({ path: "/failed" }) }],
    ]);
  });
});
