import { describe, expect, it, vi } from "vitest";
import {
  InMemoryClockifyInstallationStore,
  createClockifyAesGcmTokenCodec,
  createClockifyInstallationWebhookTokenLookup,
  createRotatingClockifyTokenCodec,
  wrapClockifyInstallationStoreWithEncryption,
  type ClockifyInstallationContext,
} from "../src";

function context(
  installedAt: number,
  authToken = "installation-secret",
): ClockifyInstallationContext {
  return {
    workspaceId: "workspace-1",
    addonId: "addon-1",
    addonUserId: "addon-user-1",
    asUser: "owner-1",
    apiUrl: "https://api.clockify.me/api",
    authToken,
    installedAt,
    webhooks: [{ path: "/expense", webhookType: "ADDON", authToken: "webhook-secret" }],
  };
}

describe("installation stores", () => {
  it("rejects a save() whose apiUrl, asUser, or addonUserId fails validation", async () => {
    const store = new InMemoryClockifyInstallationStore();
    await expect(store.save({ ...context(100), apiUrl: "" })).rejects.toThrow(/apiUrl/);
    await expect(store.save({ ...context(100), apiUrl: "not-a-url" })).rejects.toThrow(/apiUrl/);
    await expect(
      store.save({ ...context(100), apiUrl: "http://nonloopback.example/api" }),
    ).rejects.toThrow(/apiUrl/);
    await expect(store.save({ ...context(100), asUser: " " })).rejects.toThrow(/asUser/);
    await expect(store.save({ ...context(100), addonUserId: "" })).rejects.toThrow(/addonUserId/);
    await expect(
      store.save({ ...context(100), apiUrl: "http://localhost:3000/api" }),
    ).resolves.toBeUndefined();
  });

  it.each([
    "https://user:password@api.clockify.me/api",
    "https://api.clockify.me/api?tenant=one",
    "https://api.clockify.me/api#fragment",
  ])("rejects an apiUrl with URL metadata: %s", async (apiUrl) => {
    const store = new InMemoryClockifyInstallationStore();
    await expect(store.save({ ...context(100), apiUrl })).rejects.toThrow(/apiUrl/);
  });

  it("rejects malformed nested webhook credentials and descriptors", async () => {
    const store = new InMemoryClockifyInstallationStore();
    await expect(
      store.save({ ...context(100), webhooks: [{ ...context(100).webhooks![0], path: " " }] }),
    ).rejects.toThrow(/webhook path/);
    await expect(
      store.save({
        ...context(100),
        webhooks: [{ ...context(100).webhooks![0], webhookType: "OTHER" as "ADDON" }],
      }),
    ).rejects.toThrow(/webhook type/);
  });

  it("does not let a stale uninstall delete a newer installation generation", async () => {
    const store = new InMemoryClockifyInstallationStore();
    await store.save(context(100));
    await store.save(context(200, "new-secret"));

    await expect(
      store.delete({ workspaceId: "workspace-1", addonId: "addon-1", installedAt: 100 }),
    ).resolves.toBe("stale");
    await expect(store.load("workspace-1", "addon-1")).resolves.toMatchObject({
      installedAt: 200,
      authToken: "new-secret",
    });
    await store.save(context(50, "older-secret"));
    await expect(store.load("workspace-1", "addon-1")).resolves.toMatchObject({ installedAt: 200 });
  });

  it("deletes unconditionally when the caller supplies no installation generation", async () => {
    const store = new InMemoryClockifyInstallationStore();
    await store.save(context(100));
    await store.save(context(200, "new-secret"));

    await expect(store.delete({ workspaceId: "workspace-1", addonId: "addon-1" })).resolves.toBe(
      "deleted",
    );
    await expect(store.load("workspace-1", "addon-1")).resolves.toBeNull();
  });

  it("distinguishes deleted and missing records", async () => {
    const store = new InMemoryClockifyInstallationStore();
    await expect(store.delete({ workspaceId: "workspace-1", addonId: "addon-1" })).resolves.toBe(
      "missing",
    );
    await store.save(context(100));
    await expect(
      store.delete({ workspaceId: "workspace-1", addonId: "addon-1", installedAt: 100 }),
    ).resolves.toBe("deleted");
  });

  it("encrypts installation and nested webhook credential copies at rest", async () => {
    const raw = new InMemoryClockifyInstallationStore();
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);
    const encrypted = wrapClockifyInstallationStoreWithEncryption(
      raw,
      createClockifyAesGcmTokenCodec(key),
    );
    await encrypted.save(context(100));

    const persisted = await raw.load("workspace-1", "addon-1");
    expect(persisted?.authToken).not.toContain("installation-secret");
    expect(persisted?.webhooks?.[0]?.authToken).not.toContain("webhook-secret");
    await expect(encrypted.load("workspace-1", "addon-1")).resolves.toEqual(context(100));
    await expect(
      encrypted.delete({ workspaceId: "workspace-1", addonId: "addon-1", installedAt: 100 }),
    ).resolves.toBe("deleted");
  });

  it("round-trips the AES-GCM codec without a global Buffer (browser/workerd shape)", async () => {
    const originalBuffer = globalThis.Buffer;
    // @ts-expect-error simulating a runtime with no Node Buffer global
    delete globalThis.Buffer;
    try {
      const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
        "encrypt",
        "decrypt",
      ]);
      const codec = createClockifyAesGcmTokenCodec(key);
      const encoded = await codec.encode("installation-secret");
      expect(encoded).not.toContain("installation-secret");
      await expect(codec.decode(encoded)).resolves.toBe("installation-secret");
    } finally {
      globalThis.Buffer = originalBuffer;
    }
  });

  it("rejects encoding when Web Crypto's getRandomValues is unavailable", async () => {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);
    const codec = createClockifyAesGcmTokenCodec(key);
    vi.stubGlobal("crypto", { ...globalThis.crypto, getRandomValues: undefined });
    try {
      await expect(codec.encode("installation-secret")).rejects.toThrow(/Web Crypto is required/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("fails closed to null when encrypted storage is corrupt and rejects empty writes", async () => {
    const raw = new InMemoryClockifyInstallationStore();
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);
    const encrypted = wrapClockifyInstallationStoreWithEncryption(
      raw,
      createClockifyAesGcmTokenCodec(key),
    );

    await expect(encrypted.save(context(100, " "))).rejects.toThrow(/auth token/i);
    await expect(encrypted.save({ ...context(100), installedAt: Number.NaN })).rejects.toThrow(
      /installedAt/i,
    );
    await raw.save(context(100, "enc:v1:not-valid"));
    await expect(encrypted.load("workspace-1", "addon-1")).resolves.toBeNull();
  });

  it("fails closed when a durable store returns a decoded row with invalid context", async () => {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);
    const codec = createClockifyAesGcmTokenCodec(key);
    const encoded = await codec.encode("installation-secret");
    const onDecodeError = vi.fn();
    const raw = {
      load: vi.fn(async () => ({ ...context(100, encoded), apiUrl: "http://attacker.invalid" })),
      save: vi.fn(async () => undefined),
      delete: vi.fn(async () => "deleted" as const),
    };
    const encrypted = wrapClockifyInstallationStoreWithEncryption(raw, codec, onDecodeError);

    await expect(encrypted.load("workspace-1", "addon-1")).resolves.toBeNull();
    expect(onDecodeError).toHaveBeenCalledWith(expect.any(Error), "workspace-1", "addon-1");
  });

  it.each([false, true])(
    "keeps corrupt-decode loads null when the observer throws: %s",
    async (throws) => {
      const raw = new InMemoryClockifyInstallationStore();
      const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
        "encrypt",
        "decrypt",
      ]);
      const onDecodeError = vi.fn(() => {
        if (throws) throw new Error("observer failed");
      });
      const encrypted = wrapClockifyInstallationStoreWithEncryption(
        raw,
        createClockifyAesGcmTokenCodec(key),
        onDecodeError,
      );

      await raw.save(context(100, "enc:v1:not-valid"));
      await expect(encrypted.load("workspace-1", "addon-1")).resolves.toBeNull();
      expect(onDecodeError).toHaveBeenCalledTimes(1);
      expect(onDecodeError).toHaveBeenCalledWith(expect.anything(), "workspace-1", "addon-1");
    },
  );

  it("rotates encryption keys by decoding old-key rows and encoding new ones with the new key", async () => {
    const oldKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);
    const newKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);
    const oldCodec = createClockifyAesGcmTokenCodec(oldKey);
    const newCodec = createClockifyAesGcmTokenCodec(newKey);
    const rotating = createRotatingClockifyTokenCodec(newCodec, oldCodec);

    const legacyEncoded = await oldCodec.encode("pre-rotation-secret");
    await expect(rotating.decode(legacyEncoded)).resolves.toBe("pre-rotation-secret");

    const rotatedEncoded = await rotating.encode("post-rotation-secret");
    await expect(newCodec.decode(rotatedEncoded)).resolves.toBe("post-rotation-secret");
    await expect(oldCodec.decode(rotatedEncoded)).rejects.toThrow();

    const raw = new InMemoryClockifyInstallationStore();
    const store = wrapClockifyInstallationStoreWithEncryption(raw, rotating);
    const legacyWebhookEncoded = await oldCodec.encode("webhook-secret");
    await raw.save({
      ...context(100, legacyEncoded),
      webhooks: [{ path: "/expense", webhookType: "ADDON", authToken: legacyWebhookEncoded }],
    });
    await expect(store.load("workspace-1", "addon-1")).resolves.toMatchObject({
      authToken: "pre-rotation-secret",
      webhooks: [{ authToken: "webhook-secret" }],
    });
  });

  it("retains both rotating-codec errors without mutating a frozen original error", async () => {
    const newError = new Error("new codec failed");
    const originalCause = new Error("original cause");
    const oldError = Object.freeze(new Error("old codec failed", { cause: originalCause }));
    const rotating = createRotatingClockifyTokenCodec(
      { encode: vi.fn(), decode: vi.fn().mockRejectedValue(newError) },
      { encode: vi.fn(), decode: vi.fn().mockRejectedValue(oldError) },
    );

    await expect(rotating.decode("enc:v1:not-valid-at-all")).rejects.toMatchObject({
      name: "AggregateError",
      message: expect.stringContaining("Both Clockify token codecs failed"),
      errors: [newError, oldError],
      cause: oldError,
    });
    expect(oldError.cause).toBe(originalCause);
  });

  it("snapshots metadata and nested credentials before invoking a suspending codec", async () => {
    const hook = { path: "/event", webhookType: "ADDON" as const, authToken: "original-hook" };
    const record = { ...context(1), webhooks: [hook] };
    const raw = new InMemoryClockifyInstallationStore();
    const codec = {
      encode: async (value: string) => "sealed-" + value,
      decode: async (value: string) => value.slice(7),
    };
    const saving = wrapClockifyInstallationStoreWithEncryption(raw, codec).save(record);
    hook.path = "/changed";
    hook.authToken = "changed";
    record.webhooks.length = 0;
    record.installedAt = 2;
    await saving;
    expect(await raw.load(record.workspaceId, record.addonId)).toMatchObject({
      installedAt: 1,
      authToken: "sealed-installation-secret",
      webhooks: [{ path: "/event", authToken: "sealed-original-hook" }],
    });
  });

  it("authenticates metadata, webhook membership and token roles with the rotating codec", async () => {
    const key = () =>
      crypto.subtle.generateKey({ name: "AES-GCM", length: 192 }, false, ["encrypt", "decrypt"]);
    const old = createClockifyAesGcmTokenCodec(await key(), { keyId: "former" });
    const current = createClockifyAesGcmTokenCodec(await key(), { keyId: "new:key" });
    const rotating = createRotatingClockifyTokenCodec(current, old);
    const raw = new InMemoryClockifyInstallationStore();
    const record = { ...context(1), backendUrl: "https://regional.example/api" };
    await wrapClockifyInstallationStoreWithEncryption(raw, old).save(record);
    const sealed = (await raw.load(record.workspaceId, record.addonId))!;
    const onError = vi.fn();
    const read = vi.fn(async () => sealed);
    const wrapped = wrapClockifyInstallationStoreWithEncryption(
      {
        load: read,
        save: vi.fn(),
        delete: vi.fn(),
      },
      rotating,
      onError,
    );
    expect(await wrapped.load(record.workspaceId, record.addonId)).toEqual(record);
    for (const patch of [
      { installedAt: 2 },
      { workspaceId: "other" },
      { addonId: "other" },
      { apiUrl: "https://other.example" },
      { backendUrl: undefined },
      { webhooks: [] },
      { webhooks: [{ ...sealed.webhooks![0], path: "/changed" }] },
      { webhooks: [{ ...sealed.webhooks![0], authToken: sealed.authToken }] },
    ]) {
      const changed = { ...sealed, ...patch };
      read.mockResolvedValueOnce(changed);
      expect(await wrapped.load(changed.workspaceId, changed.addonId)).toBeNull();
    }
    expect(onError).toHaveBeenCalledTimes(8);
    const migrated = await rotating.migrate(await old.encode("value", "role"), "role");
    expect(migrated).toContain("enc:v2:new%3Akey:");
    await expect(current.decode(migrated, "role")).resolves.toBe("value");
    await expect(current.decode(migrated, "other")).rejects.toThrow();
  });

  it("reports a mismatched row before calling the decoder", async () => {
    const codec = { encode: vi.fn(), decode: vi.fn() };
    const onError = vi.fn();
    const store = wrapClockifyInstallationStoreWithEncryption(
      {
        load: async () => context(1),
        save: vi.fn(),
        delete: vi.fn(),
      },
      codec,
      onError,
    );
    expect(await store.load("other", "addon-1")).toBeNull();
    expect(codec.decode).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(expect.any(Error), "other", "addon-1");
  });

  it("requires secret AES-GCM keys with supported length and both usages", async () => {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 128 }, false, [
      "encrypt",
      "decrypt",
    ]);
    for (const patch of [
      { type: "public" },
      { algorithm: { name: "AES-CBC", length: 128 } },
      { algorithm: { name: "AES-GCM", length: 64 } },
      { usages: ["encrypt"] },
      { usages: ["decrypt"] },
    ]) {
      expect(() =>
        createClockifyAesGcmTokenCodec({
          type: key.type,
          algorithm: key.algorithm,
          usages: key.usages,
          ...patch,
        } as CryptoKey),
      ).toThrow(/AES-GCM/);
    }
    expect(() => createClockifyAesGcmTokenCodec(key, { keyId: " " })).toThrow(/key ID/);
  });

  it("validates the optional backend URL on write and on legacy reads", async () => {
    const raw = new InMemoryClockifyInstallationStore();
    await raw.save({ ...context(1), backendUrl: "http://[::1]:3000/api" });
    const invalid = { ...context(1), backendUrl: "http://127.1/api" };
    await expect(raw.save(invalid)).rejects.toThrow(/backendUrl/);
    const store = wrapClockifyInstallationStoreWithEncryption(
      {
        load: async () => invalid,
        save: vi.fn(),
        delete: vi.fn(),
      },
      { encode: async (x) => x, decode: async (x) => x },
    );
    expect(await store.load(invalid.workspaceId, invalid.addonId)).toBeNull();
  });

  it("looks up a stored webhook by route within the installation's base path", async () => {
    const raw = new InMemoryClockifyInstallationStore();
    const row = context(1);
    const input = { workspaceId: row.workspaceId, addonId: row.addonId, eventType: "fixture" };
    const baseUrl = "https://addon.example/mount/";
    await raw.save({
      ...row,
      webhooks: [
        { ...row.webhooks![0], path: "/mountain/expense", authToken: "unrelated" },
        { ...row.webhooks![0], path: baseUrl + "expense/" },
      ],
    });
    const lookup = createClockifyInstallationWebhookTokenLookup(raw, "/expense", { baseUrl });
    expect(await lookup(input)).toBe("webhook-secret");
    expect(await lookup({ ...input, workspaceId: "other" })).toBeUndefined();
    expect(
      await createClockifyInstallationWebhookTokenLookup(raw, "/expense")(input),
    ).toBeUndefined();
    expect(
      await createClockifyInstallationWebhookTokenLookup(raw, "/mount", { baseUrl })(input),
    ).toBeUndefined();
  });
});
