import { describe, expect, it, vi } from "vitest";
import {
  buildInstalledPayload,
  generateTestKeys,
  signTestToken,
  createTestComponentRequest,
  createTestWebhookRequest,
  createTestLifecycleRequest,
} from "../src/testing";

const { createNodeHttpAddonServer } = vi.hoisted(() => ({ createNodeHttpAddonServer: vi.fn() }));
vi.mock("../src/adapters", () => ({ createNodeHttpAddonServer }));

describe("secure server example", () => {
  it("does not start a server on import", async () => {
    await import("../snippets/secure-server");
    expect(createNodeHttpAddonServer).not.toHaveBeenCalled();
  });

  it("replaces webhook credentials on reinstall and deletes the whole installation", async () => {
    const { createSecureServerAddon, createInMemorySecureServerStore } =
      await import("../snippets/secure-server");
    const store = createInMemorySecureServerStore();
    const baseUrl = "https://example.com/addon";
    const parentOrigin = "https://host.example";
    const key = "secure-addon";
    const { publicKey, privateKey } = await generateTestKeys();
    const onExpenseCreated = vi.fn();
    const addon = createSecureServerAddon({
      key,
      name: "Example",
      baseUrl,
      parentOrigin,
      store,
      publicKey,
      onExpenseCreated,
    });
    const claims = {
      workspaceId: "ws-test",
      addonId: "addon-test",
      backendUrl: "https://backend.example/api",
    } as const;
    const token = await signTestToken(privateKey, key, claims);
    const pageToken = await signTestToken(privateKey, key, { ...claims, workspaceRole: "OWNER" });
    const component = await addon.handle(createTestComponentRequest(pageToken));
    expect(component.headers?.["content-security-policy"]).toContain(
      "frame-ancestors " + parentOrigin,
    );
    const path = "/webhooks/expense-created";
    const payload = buildInstalledPayload({
      webhooks: [{ path: baseUrl + path, webhookType: "ADDON", authToken: token }],
    });
    const install = (body: unknown) =>
      addon.handle(createTestLifecycleRequest(token, body, { path: "/lifecycle/installed" }));
    const deliver = () =>
      addon.handle(
        createTestWebhookRequest(token, "EXPENSE_CREATED", { id: "expense-1" }, { path }),
      );
    expect((await install(payload)).status).toBe(204);
    expect(await store.load(claims.workspaceId, claims.addonId)).toMatchObject({
      backendUrl: claims.backendUrl,
      installedAt: expect.any(Number),
    });
    expect((await deliver()).status).toBe(204);
    expect((await install({ ...payload, webhooks: [] })).status).toBe(204);
    expect((await deliver()).status).toBe(401);
    expect((await install(payload)).status).toBe(204);
    const deleted = createTestLifecycleRequest(
      token,
      { workspaceId: claims.workspaceId, addonId: claims.addonId, asUser: payload.asUser },
      { path: "/lifecycle/deleted" },
    );
    expect((await addon.handle(deleted)).status).toBe(204);
    expect(await store.load(claims.workspaceId, claims.addonId)).toBeNull();
    expect((await deliver()).status).toBe(401);
    expect(onExpenseCreated).toHaveBeenCalledTimes(1);
  });
});
