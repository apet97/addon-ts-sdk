import { migrationDigestTests } from "./migration-digests";
import { stalledReconciliationTests } from "./reconcile-stalls";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { afterAll, beforeAll, beforeEach, expect, it, onTestFinished } from "vitest";
import {
  createClockifyAesGcmTokenCodec,
  wrapClockifyInstallationStoreWithEncryption,
} from "../src/clockify/clockify-installation-store";
import {
  CLOCKIFY_SDK_MIGRATIONS,
  CLOCKIFY_SDK_NAMESPACE,
  createClockifyStores,
  createD1ClockifyStores,
  createD1Database,
  defineInstallationTable,
  migrate,
  sql,
  type ClockifyStores,
} from "../src/stores/d1";

const mf = new Miniflare(
  convertV4MiniflareOptions({
    modules: true,
    script: 'export default { fetch() { return new Response("ok"); } }',
    d1Databases: { DB: "clockify-stores-test" },
  }),
);
const ids = { workspaceId: "W", addonId: "A" };
const epoch = 1_700_000_000_000;
const record = {
  ...ids,
  installedAt: epoch,
  addonUserId: "user",
  asUser: "owner",
  apiUrl: "https://api.example.invalid",
  backendUrl: "https://backend.example.invalid",
  authToken: "installation-fixture",
  webhooks: [{ webhookType: "ADDON" as const, path: "/entry", authToken: "hook-fixture" }],
};
let time = epoch;
let stores: ClockifyStores;

beforeAll(async () => {
  stores = await createD1ClockifyStores(await mf.getD1Database("DB"), {
    now: () => time,
    completedTtlMs: 1,
  });
});
afterAll(async () => {
  await mf.dispose();
});
beforeEach(async () => {
  time = epoch;
  await stores.db.atomic([
    sql("DELETE FROM clockify_installations"),
    sql("DELETE FROM clockify_webhook_leases"),
  ]);
});

stalledReconciliationTests(async () => {
  await stores.installations.save(record);
  return stores.db;
});

migrationDigestTests(async () => {
  const own = new Miniflare(
    convertV4MiniflareOptions({ modules: true, script: "export default {}", d1Databases: ["DB"] }),
  );
  onTestFinished(() => own.dispose());
  return createD1Database(await own.getD1Database("DB"));
});

it("retries foreign key setup after a failed first request and shares it between callers", async () => {
  const binding = await mf.getD1Database("DB");
  let attempts = 0;
  const failure = new Error("D1 unavailable");
  const db = createD1Database({
    prepare(query) {
      if (query === "PRAGMA foreign_keys = ON" && ++attempts === 1)
        return {
          bind() {
            return this;
          },
          async all() {
            throw failure;
          },
        };
      return binding.prepare(query);
    },
    batch: binding.batch.bind(binding),
  });
  const check = sql("PRAGMA foreign_keys");
  await expect(db.atomic([])).resolves.toEqual([]);
  expect(attempts).toBe(0);
  const pending = [db.run(check), db.atomic([check])];
  expect(await Promise.allSettled(pending)).toEqual([
    { status: "rejected", reason: failure },
    { status: "rejected", reason: failure },
  ]);
  expect(attempts).toBe(1);
  expect(await db.atomic([check])).toEqual([[{ foreign_keys: 1 }]]);
  expect(await db.run(check)).toEqual([{ foreign_keys: 1 }]);
  expect(attempts).toBe(2);
});

it("accepts successful D1 writes without returned rows", async () => {
  const db = createD1Database({
    prepare: () => ({
      bind() {
        return this;
      },
      all: async () => ({}),
    }),
    batch: async (statements) => statements.map(() => ({})),
  });
  const write = sql("DELETE FROM entries");
  expect(await db.run(write)).toEqual([]);
  expect(await db.atomic([write, write])).toEqual([[], []]);
});

it("runs non-idempotent D1 migrations once across concurrent adapters and reclaims a stale lock", async () => {
  const db = createD1Database(await mf.getD1Database("DB"));
  const namespace = "d1-race";
  await db.run(sql("INSERT INTO clockify_migrations VALUES (?, 0, 1)", [namespace]));
  const options = {
    namespace,
    migrations: [
      { version: 1, statements: ["CREATE TABLE d1_events (event TEXT)"] },
      { version: 2, statements: ["INSERT INTO d1_events VALUES ('once')"] },
    ],
  };
  const versions = await Promise.all([migrate(db, options), migrate(stores.db, options)]);
  expect(versions.flat()).toEqual([1, 2]);
  expect(await db.run(sql("SELECT * FROM d1_events"))).toEqual([{ event: "once" }]);
  expect(
    await db.run(
      sql("SELECT version FROM clockify_migrations WHERE namespace = ? ORDER BY version", [
        namespace,
      ]),
    ),
  ).toEqual([{ version: 1 }, { version: 2 }]);
});

it("fences a displaced D1 migrator and preserves the replacement reservation", async () => {
  const { db } = stores;
  const namespace = "displaced";
  const peer = createD1Database(await mf.getD1Database("DB"));
  await db.run(sql("CREATE TABLE guarded (id INTEGER)"));
  const replacement = Date.now() + 60_000;
  const work = db.withMigrationLock!(namespace, async (locked) => {
    await peer.run(
      sql("UPDATE clockify_migrations SET applied_at = ? WHERE namespace = ? AND version = 0", [
        replacement,
        namespace,
      ]),
    );
    await locked.atomic([sql("INSERT INTO guarded VALUES (1)")]);
  });
  await expect(work).rejects.toThrow();
  expect(await db.run(sql("SELECT * FROM guarded"))).toEqual([]);
  expect(
    await db.run(
      sql("DELETE FROM clockify_migrations WHERE namespace = ? RETURNING applied_at", [namespace]),
    ),
  ).toEqual([{ applied_at: replacement }]);
});

it("checks the migration ledger on a second binding and rolls back a failed migration batch", async () => {
  const db = createD1Database(await mf.getD1Database("DB"));
  expect(await db.run(sql("PRAGMA foreign_keys"))).toEqual([{ foreign_keys: 1 }]);
  expect(
    await migrate(db, { namespace: CLOCKIFY_SDK_NAMESPACE, migrations: CLOCKIFY_SDK_MIGRATIONS }),
  ).toEqual([]);
  expect(
    await db.run(
      sql(
        "SELECT version, applied_at FROM clockify_migrations WHERE namespace = ? ORDER BY version",
        [CLOCKIFY_SDK_NAMESPACE],
      ),
    ),
  ).toEqual([
    { version: 1, applied_at: epoch },
    { version: 2, applied_at: epoch },
    { version: 3, applied_at: epoch },
    { version: 4, applied_at: epoch },
  ]);
  const namespace = "app";
  const create = "CREATE TABLE counts (id INTEGER PRIMARY KEY)";
  const insert = "INSERT INTO counts VALUES (1)";
  await expect(
    migrate(db, { namespace, migrations: [{ version: 1, statements: [create, insert, insert] }] }),
  ).rejects.toThrow(/UNIQUE/);
  expect(
    await migrate(db, { namespace, migrations: [{ version: 1, statements: [create, insert] }] }),
  ).toEqual([1]);
  expect(await db.atomic([])).toEqual([]);
  expect(
    await db.atomic([
      sql("INSERT INTO counts VALUES (?)", [2]),
      sql("DELETE FROM counts WHERE id = ? RETURNING id", [1]),
      sql("SELECT * FROM counts"),
    ]),
  ).toEqual([[], [{ id: 1 }], [{ id: 2 }]]);
});

it("keeps the winning CAS value and rejects writes after uninstall", async () => {
  const { installations, settings } = stores;
  const write = {
    ...ids,
    expectedGeneration: String(crypto.randomUUID()),
    expectedRevision: 0,
    values: { ids: ["first"] },
  };
  const missing = { ok: false, reason: "missing-installation" };
  expect(await settings.save(write)).toEqual(missing);
  await installations.save(record);
  write.expectedGeneration = (await settings.load("W", "A"))!.generation;
  expect(await settings.save(write)).toEqual({ ok: true, revision: 1 });
  const contest = await Promise.all(
    ["one", "two"].map((value) =>
      settings.save({
        ...ids,
        expectedGeneration: write.expectedGeneration,
        expectedRevision: 1,
        values: { value },
      }),
    ),
  );
  expect(contest).toEqual(
    expect.arrayContaining([
      { ok: true, revision: 2 },
      { ok: false, reason: "revision-conflict" },
    ]),
  );
  expect(await settings.load("W", "A")).toEqual({
    generation: write.expectedGeneration,
    revision: 2,
    values: { value: contest[0].ok ? "one" : "two" },
  });
  expect(await installations.delete(ids)).toBe("deleted");
  expect(await settings.save({ ...write, expectedRevision: 2 })).toEqual(missing);
  expect(await settings.load("W", "A")).toBeNull();
});

it("stores v2 ciphertext, rejects changed metadata and cascades every installation child in D1", async () => {
  const { installations, settings, db, reconcileLeases } = stores;
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
  const encrypted = wrapClockifyInstallationStoreWithEncryption(
    installations,
    createClockifyAesGcmTokenCodec(key),
  );
  await encrypted.save(record);
  const raw = await installations.load("W", "A");
  expect(raw?.authToken).toMatch(/^enc:v2:/);
  expect(raw?.webhooks?.[0].authToken).toMatch(/^enc:v2:/);
  for (const edit of [
    "installed_at = installed_at - 1",
    "backend_url = NULL",
    "backend_url = 'https://other.invalid'",
  ]) {
    await db.run(sql(`UPDATE clockify_installations SET ${edit}`));
    expect(await encrypted.load("W", "A")).toBeNull();
    await encrypted.save(record);
  }
  const stale = { ...record, installedAt: epoch - 1 };
  await encrypted.save(stale);
  expect(await encrypted.load("W", "A")).toEqual(record);
  expect(await installations.setStatus("W", "A", "INACTIVE")).toBe(true);
  expect(await installations.getStatus("W", "A")).toBe("INACTIVE");
  await db.run(
    sql(
      defineInstallationTable({
        name: "items",
        columnsSql: "item_id TEXT NOT NULL",
        primaryKeySql: "workspace_id, addon_id, item_id",
      }),
    ),
  );
  const insert = sql("INSERT INTO items VALUES ('W','A','item')");
  await db.run(insert);
  await settings.save({
    ...ids,
    expectedGeneration: (await settings.load("W", "A"))!.generation,
    expectedRevision: 0,
    values: { enabled: true },
  });
  const lease = { ...ids, key: "entry", owner: "a", leaseMs: 5 };
  expect(await reconcileLeases.startReconcile(lease)).toBe("acquired");
  const once = reconcileLeases.once("W", "A");
  expect(await once.claim("event", "a", 2)).toBe(true);
  expect(await once.complete("event", "a")).toBe(true);
  expect(await encrypted.delete(stale)).toBe("stale");
  const children = ["items", "clockify_settings", "clockify_installation_webhook_leases"].map(
    (table) => sql(`SELECT workspace_id FROM ${table}`),
  );
  const before = await db.atomic(children);
  expect(before.map((rows) => rows.length)).toEqual([1, 1, 2]);
  await expect(db.atomic([sql("DELETE FROM clockify_installations"), insert])).rejects.toThrow(
    /FOREIGN KEY/,
  );
  expect(await db.atomic(children)).toEqual(before);
  expect(await encrypted.delete(record)).toBe("deleted");
  expect(await encrypted.delete(record)).toBe("missing");
  expect(await db.atomic(children)).toEqual([[], [], []]);
  await expect(db.run(insert)).rejects.toThrow(/FOREIGN KEY/);
  expect(await reconcileLeases.finishReconcile(lease)).toBe("lost");
});

it("fences expired owners, retains only the latest completion and treats one millisecond as finite", async () => {
  const { webhookLeases: leases } = stores;
  expect(await leases.claimState("item", "a", 1)).toBe("acquired");
  expect(await leases.claimState("item", "b", 1)).toBe("in_progress");
  time++;
  expect(await leases.claim("item", "b", 1)).toBe(true);
  expect(await leases.release("item", "a")).toBe(false);
  expect(await leases.complete("item", "a")).toBe(false);
  expect(await leases.complete("item", "b")).toBe(true);
  expect(await leases.claimState("item", "a", 1)).toBe("completed");
  time++;
  expect(await leases.size()).toBe(0);
  const retained = createClockifyStores(stores.db, {
    now: () => time,
    maxCompletedEntries: 1,
  }).webhookLeases;
  for (const key of ["one", "two"]) {
    expect(await retained.claim(key, "owner", 1)).toBe(true);
    expect(await retained.complete(key, "owner")).toBe(true);
  }
  time += 1_000_000;
  expect(await retained.size()).toBe(1);
  expect(await retained.claimState("two", "owner", 1)).toBe("completed");
  expect(await retained.claim("one", "owner", 1)).toBe(true);
});

it("merges multiple dirty notifications and leaves a completed once lease untouched", async () => {
  const { installations, reconcileLeases: leases } = stores;
  const input = { ...ids, key: "item", owner: "a", leaseMs: 3 };
  expect(await leases.startReconcile(input)).toBe("missing-installation");
  await installations.save(record);
  const once = leases.once("W", "A");
  expect(await once.claim("event", "a", 5)).toBe(true);
  expect(await once.claim("event", "b", 5)).toBe(false);
  expect(await once.complete("event", "a", 5)).toBe(true);
  expect(await leases.startReconcile(input)).toBe("acquired");
  time += 2;
  expect(
    await Promise.all(["b", "c"].map((owner) => leases.startReconcile({ ...input, owner }))),
  ).toEqual(["dirty", "dirty"]);
  expect(await leases.finishReconcile({ ...input, owner: "b" })).toBe("lost");
  expect(await leases.finishReconcile(input)).toBe("again");
  time++;
  expect(await leases.finishReconcile(input)).toBe("idle");
  expect(await once.claimState("event", "b", 3)).toBe("completed");
  time += 2;
  expect(await once.claimState("event", "b", 3)).toBe("acquired");
  await leases.clearForInstallation("W", "A");
  expect(await once.release("event", "b")).toBe(false);
});

it("prunes expired once completions without removing running or retained deliveries", async () => {
  const { db, installations, reconcileLeases } = stores;
  await installations.save(record);
  const once = reconcileLeases.once("W", "A");
  for (const key of ["expired", "retained", "running", "new"]) {
    expect(await once.claim(key, "a", 10)).toBe(true);
  }
  expect(await once.complete("expired", "a", 1)).toBe(true);
  expect(await once.complete("retained", "a", 5)).toBe(true);
  time++;
  expect(await once.complete("new", "a")).toBe(true);
  const rows = await db.run(
    sql("SELECT lease_key FROM clockify_installation_webhook_leases ORDER BY lease_key"),
  );
  expect(rows.map((row) => row.lease_key)).toEqual(["new", "retained", "running"]);
});
