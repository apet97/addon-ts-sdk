import { emulateAddon, type AddonEmulator } from "@apet97/clockify115-testkit/addon";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  createClockifyAesGcmTokenCodec,
  createRotatingClockifyTokenCodec,
  type ClockifyTokenCodec,
} from "../src/clockify/clockify-installation-store";
import { action, defineAddon, type AddonInstance, type HandlerContext } from "../src/define";
import { sql, sqlText } from "../src/stores/sql";
import { createSqliteDatabase } from "../src/stores/sqlite";

const newCodec = async () =>
  createClockifyAesGcmTokenCodec(
    await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]),
  );

/** An installed add-on whose action runs what a test gives it. */
async function bench(store: "sqlite" | "memory", codec: ClockifyTokenCodec | undefined) {
  const db = store === "sqlite" ? createSqliteDatabase(":memory:") : undefined;
  onTestFinished(() => db?.close());
  let run: (ctx: HandlerContext) => unknown;
  let result: unknown;
  const addon = defineAddon({
    key: "secrets",
    name: "Secrets",
    baseUrl: "https://secrets.example",
    store,
    actions: {
      go: action({
        handler: async (ctx) => {
          result = await run(ctx);
          return { ok: true };
        },
      }),
    },
  });
  const { manifest } = await addon.compile();
  const clock: AddonEmulator = emulateAddon({
    manifest,
    handler: (request) => app.fetchHandler(request),
  });
  onTestFinished(() => clock.close());
  const errors: string[] = [];
  const boot = (next = codec): ReturnType<typeof addon.instantiate> =>
    addon.instantiate({
      parentOrigin: "https://app.clockify.me",
      publicKey: clock.publicKeyPem,
      fetch: clock.fetch,
      db,
      codec: next,
      onError: (error) => errors.push(String(error)),
    });
  let app: AddonInstance = await boot();
  expect((await clock.sendLifecycle("INSTALLED")).ok).toBe(true);
  return {
    db: db!,
    clock,
    errors,
    async restart(next: ClockifyTokenCodec) {
      app = await boot(next);
    },
    async use<T>(next: (ctx: HandlerContext) => T): Promise<Awaited<T>> {
      run = next;
      const { status } = await clock.sendFromComponent("/actions/go", { method: "POST", body: {} });
      if (status !== 200) throw new Error(`HTTP ${status}`);
      return result as Awaited<T>;
    },
  };
}

describe("ctx.secrets", () => {
  it("keeps a secret encrypted, bound to its name, until uninstall", async () => {
    const it = await bench("sqlite", await newCodec());
    await it.use(async ({ secrets }) => {
      await secrets.put("signing", "first value of the secret");
      await secrets.put("signing", "second value of the secret");
      await secrets.put("calendar:user-1", "https://calendar.example/private");
    });
    expect(
      await it.use(({ secrets }) => Promise.all([secrets.get("signing"), secrets.get("other")])),
    ).toEqual(["second value of the secret", undefined]);
    const stored = () => it.db.run(sql("SELECT * FROM clockify_addon_data ORDER BY item_key DESC"));
    const rows = await stored();
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toMatch(/value of the secret|calendar\.example/);
    // A value that is copied to another name does not open.
    await it.db.run(
      sql("UPDATE clockify_addon_data SET value_json = ? WHERE item_key = 'signing'", [
        sqlText(rows[1]!.value_json, "value_json"),
      ]),
    );
    await expect(it.use(({ secrets }) => secrets.get("signing"))).rejects.toThrow("HTTP 500");
    expect(it.errors.join()).toContain("Cannot read the secret signing");
    expect(it.errors.join()).not.toContain("calendar.example");
    expect(
      await it.use(async ({ secrets }) => [
        await secrets.delete("signing"),
        await secrets.delete("signing"),
      ]),
    ).toEqual([true, false]);
    expect((await it.clock.sendLifecycle("DELETED")).ok).toBe(true);
    expect(await stored()).toEqual([]);
  });

  it("keeps the kit's own values out of ctx.storage", async () => {
    const it = await bench("sqlite", await newCodec());
    await it.use(({ secrets }) => secrets.put("signing", "kept"));
    const [row] = await it.db.run(sql("SELECT collection FROM clockify_addon_data"));
    const collection = sqlText(row!.collection, "collection");
    await expect(it.use(({ storage }) => storage.delete(collection, "signing"))).rejects.toThrow(
      "HTTP 500",
    );
    expect(it.errors.join()).toContain("Name a collection");
    expect(await it.use(({ secrets }) => secrets.get("signing"))).toBe("kept");
  });

  it("does not open a value that another installation saved", async () => {
    const codec = await newCodec();
    const [first, second] = [await bench("sqlite", codec), await bench("sqlite", codec)];
    expect(first.clock.workspaceId).toBe(second.clock.workspaceId);
    expect(first.clock.addonId).not.toBe(second.clock.addonId);
    for (const { use } of [first, second])
      await use(({ secrets }) => secrets.put("signing", "kept"));
    const [saved] = await first.db.run(sql("SELECT value_json FROM clockify_addon_data"));
    await second.db.run(
      sql("UPDATE clockify_addon_data SET value_json = ?", [
        sqlText(saved!.value_json, "value_json"),
      ]),
    );
    await expect(second.use(({ secrets }) => secrets.get("signing"))).rejects.toThrow("HTTP 500");
    expect(second.errors.join()).toContain("Cannot read the secret signing");
  });

  it("reads a secret after the key was rotated", async () => {
    const old = await newCodec();
    const it = await bench("sqlite", old);
    await it.use(({ secrets }) => secrets.put("signing", "kept"));
    await it.restart(createRotatingClockifyTokenCodec(await newCodec(), old));
    expect(await it.use(({ secrets }) => secrets.get("signing"))).toBe("kept");
  });

  it("works in memory, and refuses to keep a secret in a database without a key", async () => {
    const memory = await bench("memory", undefined);
    await memory.use(({ secrets }) => secrets.put("signing", "kept"));
    expect(await memory.use(({ secrets }) => secrets.get("signing"))).toBe("kept");
    await expect(memory.use(({ secrets }) => secrets.put("signing", ""))).rejects.toThrow("500");
    const open = await bench("sqlite", undefined);
    await expect(open.use(({ secrets }) => secrets.put("signing", "x"))).rejects.toThrow("500");
    expect(open.errors.join()).toContain("needs the token codec");
  });
});
