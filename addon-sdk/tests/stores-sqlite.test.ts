import { migrationDigestTests } from "./migration-digests";
import { stalledReconciliationTests } from "./reconcile-stalls";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  createClockifyAesGcmTokenCodec,
  wrapClockifyInstallationStoreWithEncryption,
} from "../src/clockify/clockify-installation-store";
import { runClockifyIdempotentWebhook } from "../src/clockify/clockify-webhook-idempotency";
import {
  CLOCKIFY_SDK_MIGRATIONS,
  CLOCKIFY_SDK_NAMESPACE,
  createClockifyStores,
  createSqliteClockifyStores,
  createSqliteDatabase,
  defineInstallationTable,
  migrate,
  sql,
  type ClockifyStoreOptions,
} from "../src/stores/sqlite";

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
  webhooks: [{ path: "/entry", webhookType: "ADDON" as const, authToken: "hook-fixture" }],
};
const appTable = {
  name: "app_rows",
  columnsSql: "entry_id TEXT NOT NULL, hours INTEGER NOT NULL",
  primaryKeySql: "PRIMARY KEY (workspace_id, addon_id, entry_id)",
  extraConstraintsSql: "CHECK (hours >= 0)",
};

migrationDigestTests(async () => {
  const db = createSqliteDatabase(":memory:");
  onTestFinished(db.close);
  return db;
});

function temporaryFile() {
  const directory = mkdtempSync(join(__dirname, ".stores-sqlite-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, "stores.db");
}

async function memory(options?: ClockifyStoreOptions) {
  const stores = await createSqliteClockifyStores(":memory:", options);
  onTestFinished(stores.close);
  return stores;
}

async function encryptedStore(stores: Awaited<ReturnType<typeof memory>>) {
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
  return wrapClockifyInstallationStoreWithEncryption(
    stores.installations,
    createClockifyAesGcmTokenCodec(key, { keyId: "current" }),
  );
}

stalledReconciliationTests(async () => {
  const { db, installations } = await memory();
  await installations.save(record);
  return db;
});

it("retries a busy WAL setup and closes the connection after a permanent setup error", async () => {
  const exec = DatabaseSync.prototype.exec;
  const failure = new Error("WAL unavailable");
  let attempts = 0;
  const setup = vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (
    this: DatabaseSync,
    query,
  ) {
    if (query === "PRAGMA journal_mode = WAL") {
      attempts++;
      if (attempts === 1) throw Object.assign(new Error("busy"), { errcode: 261 });
      if (attempts === 3) throw failure;
    }
    return exec.call(this, query);
  });
  const close = vi.spyOn(DatabaseSync.prototype, "close");
  try {
    const db = createSqliteDatabase(temporaryFile());
    try {
      expect(await db.run(sql("PRAGMA journal_mode"))).toEqual([{ journal_mode: "wal" }]);
    } finally {
      db.close();
    }
    expect(() => createSqliteDatabase(temporaryFile())).toThrow(failure);
    expect(attempts).toBe(3);
    expect(close).toHaveBeenCalledTimes(2);
  } finally {
    setup.mockRestore();
    close.mockRestore();
  }
});

it("tries a busy WAL setup again after short random pauses, so that two connections do not stay in step", () => {
  const exec = DatabaseSync.prototype.exec;
  let now = 0;
  const pauses: number[] = [];
  const mocks = [
    vi.spyOn(performance, "now").mockImplementation(() => now),
    vi.spyOn(Atomics, "wait").mockImplementation((_cells, _index, _value, pause = 0) => {
      pauses.push(pause);
      now += pause;
      return "timed-out";
    }),
    vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (
      this: DatabaseSync,
      query,
    ) {
      if (query === "PRAGMA journal_mode = WAL" && now < 4900)
        throw Object.assign(new Error("busy"), { errcode: 261 });
      return exec.call(this, query);
    }),
  ];
  try {
    createSqliteDatabase(temporaryFile()).close();
  } finally {
    for (const mock of mocks) mock.mockRestore();
  }
  expect(Math.max(...pauses)).toBeLessThanOrEqual(64);
  expect(new Set(pauses).size).toBe(pauses.length);
});

it("races independent SQLite connections in two threads on migration, claim and both CAS paths", async () => {
  const filename = temporaryFile();
  const barriers = new Int32Array(new SharedArrayBuffer(5 * Int32Array.BYTES_PER_ELEMENT));
  const workers = ["first", "second"].map(
    (owner) =>
      new Worker(
        `
    const { workerData, parentPort } = require("node:worker_threads");
    const { filename, modulePath, record, owner, barriers } = workerData;
    require("tsx/cjs/api").register();
    const {createSqliteDatabase, createClockifyStores, migrate,
      CLOCKIFY_SDK_NAMESPACE, CLOCKIFY_SDK_MIGRATIONS} = require(modulePath);
    function meet(index) {
      Atomics.add(barriers, index, 1);
      Atomics.notify(barriers, index);
      if (Atomics.wait(barriers, index, 1, 5000) === "timed-out") throw Error("Peer did not arrive");
    }
    async function race() {
      meet(0);
      const db = createSqliteDatabase(filename);
      try {
        meet(1);
        const versions = await migrate(db, { namespace: CLOCKIFY_SDK_NAMESPACE, migrations: CLOCKIFY_SDK_MIGRATIONS });
        const stores = createClockifyStores(db, { now: () => record.installedAt });
        await stores.installations.save(record);
        meet(2);
        const claim = await stores.webhookLeases.claimState("key", owner, 50);
        const { generation: expectedGeneration } = await stores.settings.load(record.workspaceId, record.addonId);
        const save = expectedRevision => stores.settings.save({ ...record, expectedGeneration, expectedRevision, values: {owner} });
        meet(3);
        const first = await save(0);
        meet(4);
        const next = await save(1);
        return {owner, versions, claim, first, next};
      } finally {
        db.close();
      }
    }
    race().then(result => parentPort.postMessage(result));
  `,
        {
          eval: true,
          execArgv: [],
          env: { ...process.env, TSX_DISABLE_CACHE: "1" },
          workerData: {
            filename,
            modulePath: join(__dirname, "../src/stores/sqlite.ts"),
            record,
            owner,
            barriers,
          },
        },
      ),
  );
  try {
    const results = await Promise.all(
      workers.map(async (worker) => (await once(worker, "message"))[0]),
    );
    expect(results.flatMap((r) => r.versions)).toEqual([1, 2, 3, 4]);
    expect(results.map((r) => r.claim).sort()).toEqual(["acquired", "in_progress"]);
    for (const [index, field] of ["first", "next"].entries()) {
      expect(results.map((r) => r[field])).toEqual(
        expect.arrayContaining([
          { ok: true, revision: index + 1 },
          { ok: false, reason: "revision-conflict" },
        ]),
      );
    }
    const stores = await createSqliteClockifyStores({ filename }, { now: () => epoch });
    try {
      expect(await stores.settings.load("W", "A")).toEqual({
        generation: expect.any(String),
        revision: 2,
        values: { owner: results.find((r) => r.next.ok).owner },
      });
      expect(
        await stores.webhookLeases.complete(
          "key",
          results.find((r) => r.claim === "acquired").owner,
        ),
      ).toBe(true);
    } finally {
      stores.close();
    }
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
}, 15000);

it("serializes async migrations on one event loop and rolls back failed migrations and batches", async () => {
  const filename = temporaryFile();
  const a = createSqliteDatabase(filename);
  const b = createSqliteDatabase(filename);
  try {
    expect(await b.run(sql("PRAGMA journal_mode"))).toEqual([{ journal_mode: "wal" }]);
    expect(await b.run(sql("PRAGMA busy_timeout"))).toEqual([{ timeout: 5000 }]);
    const options = {
      namespace: "app",
      migrations: [{ version: 1, statements: ["CREATE TABLE app (id INTEGER PRIMARY KEY)"] }],
    };
    expect((await Promise.all([migrate(a, options), migrate(b, options)])).flat()).toEqual([1]);
    const duplicate = sql("INSERT INTO app VALUES (?)", [1]);
    await expect(
      migrate(a, {
        namespace: "app",
        migrations: [{ version: 2, statements: [duplicate, duplicate] }],
      }),
    ).rejects.toThrow(/UNIQUE/);
    await expect(b.atomic([duplicate, duplicate])).rejects.toThrow(/UNIQUE/);
    await expect(
      a.atomic([duplicate, sql("INSERT OR ROLLBACK INTO app VALUES (1)")]),
    ).rejects.toThrow(/UNIQUE/);
    expect(await a.run(sql("SELECT * FROM app"))).toEqual([]);
    expect(
      await migrate(b, { namespace: "app", migrations: [{ version: 2, statements: [duplicate] }] }),
    ).toEqual([2]);
    expect(
      await a.atomic([
        sql("UPDATE app SET id = 2 RETURNING id"),
        sql("DELETE FROM app RETURNING id"),
      ]),
    ).toEqual([[{ id: 2 }], [{ id: 2 }]]);
  } finally {
    a.close();
    b.close();
  }
});

it.each(["its own connection", "the same connection"])(
  "keeps each answered write of a caller on %s when a batch fails",
  async (connection) => {
    const filename = temporaryFile();
    const batches = createSqliteDatabase(filename);
    const other = createSqliteDatabase(filename);
    try {
      await batches.atomic([
        sql("CREATE TABLE app (id INTEGER PRIMARY KEY)"),
        sql("CREATE TABLE log (n INTEGER)"),
      ]);
      const db = connection === "the same connection" ? batches : other;
      let refused = 0;
      async function writeBatches() {
        for (const id of [1, 1, 2, 3, 3, 4, 5])
          try {
            await batches.atomic([sql("INSERT INTO app VALUES (?)", [id])]);
          } catch {
            refused++;
          }
      }
      const answered: unknown[] = [];
      async function writeLog() {
        for (let n = 0; n < 8; n++)
          answered.push(...(await db.run(sql("INSERT INTO log VALUES (?) RETURNING n", [n]))));
      }
      await Promise.all([writeBatches(), writeLog()]);
      expect(refused).toBe(2);
      expect(answered).toHaveLength(8);
      expect(await batches.run(sql("SELECT n FROM log ORDER BY n"))).toEqual(answered);
    } finally {
      batches.close();
      other.close();
    }
  },
);

it("keeps the newest encrypted generation and cascades exactly one installation on a matching delete", async () => {
  const stores = await memory();
  const { db, installations, settings, reconcileLeases } = stores;
  const encrypted = await encryptedStore(stores);
  expect(await db.run(sql("PRAGMA foreign_keys"))).toEqual([{ foreign_keys: 1 }]);
  expect(await installations.getStatus("W", "A")).toBeNull();
  expect(await installations.setStatus("W", "A", "ACTIVE")).toBe(false);
  expect(await encrypted.delete(record)).toBe("missing");
  await encrypted.save(record);
  expect(await installations.setStatus("W", "A", "INACTIVE")).toBe(true);
  await encrypted.save({ ...record, authToken: "replacement" });
  expect(await installations.getStatus("W", "A")).toBe("INACTIVE");
  expect((await encrypted.load("W", "A"))?.authToken).toBe("replacement");
  const newest = { ...record, installedAt: epoch + 1 };
  await encrypted.save(newest);
  await encrypted.save(record);
  expect(await installations.getStatus("W", "A")).toBe("ACTIVE");
  const raw = await installations.load("W", "A");
  expect(raw?.authToken).toMatch(/^enc:v2:current:/);
  expect(raw?.webhooks?.[0].authToken).toMatch(/^enc:v2:current:/);
  expect(await encrypted.load("W", "A")).toStrictEqual(newest);
  await db.run(sql(defineInstallationTable(appTable)));
  const insert = sql("INSERT INTO app_rows VALUES ('W','A','entry',2)");
  await db.run(insert);
  await encrypted.save({ ...record, addonId: "B" });
  for (const addonId of ["A", "B"]) {
    expect(
      await settings.save({
        ...ids,
        addonId,
        expectedGeneration: (await settings.load("W", addonId))!.generation,
        expectedRevision: 0,
        values: { enabled: true },
      }),
    ).toEqual({ ok: true, revision: 1 });
    expect(
      await reconcileLeases.startReconcile({
        ...ids,
        addonId,
        key: "entry",
        owner: "x",
        leaseMs: 100,
      }),
    ).toBe("acquired");
    expect(await reconcileLeases.once("W", addonId).claim("event", "x", 100)).toBe(true);
  }
  expect(await encrypted.delete(record)).toBe("stale");
  expect(await settings.load("W", "A")).toEqual({
    generation: expect.any(String),
    revision: 1,
    values: { enabled: true },
  });
  const children = ["app_rows", "clockify_settings", "clockify_installation_webhook_leases"].map(
    (table) => sql(`SELECT addon_id FROM ${table} ORDER BY addon_id`),
  );
  const a = { addon_id: "A" },
    b = { addon_id: "B" };
  expect(await db.atomic(children)).toEqual([[a], [a, b], [a, a, b, b]]);
  expect(await encrypted.delete(newest)).toBe("deleted");
  expect(await encrypted.load("W", "A")).toBeNull();
  expect(await db.atomic(children)).toEqual([[], [b], [b, b]]);
  await expect(db.run(insert)).rejects.toThrow(/FOREIGN KEY/);
  expect(await encrypted.delete(ids)).toBe("missing");
  expect(await encrypted.delete({ ...ids, addonId: "B" })).toBe("deleted");
});

it.each([
  ["installed_at = installed_at + 1", "W", "A"],
  ["backend_url = 'https://other.example.invalid'", "W", "A"],
  ["backend_url = NULL", "W", "A"],
  ["api_url = 'https://other.example.invalid'", "W", "A"],
  ["as_user = 'other'", "W", "A"],
  ["addon_user_id = 'other'", "W", "A"],
  ["workspace_id = 'V'", "V", "A"],
  ["addon_id = 'B'", "W", "B"],
  ["webhooks_json = replace(webhooks_json, '/entry', '/other')", "W", "A"],
  ["webhooks_json = replace(webhooks_json, 'enc:v2:', 'bad:')", "W", "A"],
  ["auth_token = 'bad'", "W", "A"],
])("fails v2 authentication after %s", async (change, workspaceId, addonId) => {
  const stores = await memory();
  const encrypted = await encryptedStore(stores);
  await encrypted.save(record);
  await stores.db.run(sql(`UPDATE clockify_installations SET ${change}`));
  expect(await encrypted.load(workspaceId, addonId)).toBeNull();
});

it("rejects unsafe table definitions and enforces application constraints", async () => {
  for (const change of [
    { name: "Bad" },
    { name: "app.rows" },
    { name: "1app" },
    { name: "x; SELECT 1" },
    { primaryKeySql: "workspace_id, bad-name" },
    { columnsSql: "x TEXT, Mixed TEXT" },
    { columnsSql: "x TEXT, bad-name INTEGER" },
    { columnsSql: "x TEXT," },
    { columnsSql: "x TEXT); DROP TABLE app_rows" },
    { columnsSql: "x TEXT) /*" },
    { columnsSql: "x TEXT)" },
    { columnsSql: "CHECK (" },
    { extraConstraintsSql: "--" },
    { extraConstraintsSql: "CHECK ('x)" },
    { columnsSql: " " },
  ])
    expect(() => defineInstallationTable({ ...appTable, ...change })).toThrow(/Invalid SQL/);
  const { db, installations } = await memory();
  await installations.save({ ...record, backendUrl: undefined, webhooks: undefined });
  expect(await installations.load("W", "A")).toEqual({
    ...record,
    backendUrl: undefined,
    webhooks: undefined,
  });
  await db.run(sql(defineInstallationTable(appTable)));
  await expect(db.run(sql("INSERT INTO app_rows VALUES ('W','A','k',-1)"))).rejects.toThrow(
    /CHECK/,
  );
});

it("reports missing installations, conflicts and the safe revision limit without replacing settings", async () => {
  const { db, settings, installations } = await memory();
  const write = {
    ...ids,
    expectedGeneration: String(crypto.randomUUID()),
    expectedRevision: 0,
    values: { ids: ["one"], enabled: false },
  };
  expect(await settings.save(write)).toEqual({ ok: false, reason: "missing-installation" });
  expect(await settings.load("W", "A")).toBeNull();
  await installations.save(record);
  write.expectedGeneration = (await settings.load("W", "A"))!.generation;
  const conflict = { ok: false, reason: "revision-conflict" };
  const max = Number.MAX_SAFE_INTEGER;
  expect(await settings.save({ ...write, expectedRevision: 1 })).toEqual(conflict);
  await expect(settings.save({ ...write, expectedRevision: -1 })).rejects.toThrow(
    /expectedRevision/,
  );
  expect(await settings.save(write)).toEqual({ ok: true, revision: 1 });
  write.values.ids.push("two");
  expect(await settings.save(write)).toEqual(conflict);
  expect(await settings.load("W", "A")).toEqual({
    generation: write.expectedGeneration,
    revision: 1,
    values: { ids: ["one"], enabled: false },
  });
  await db.run(sql("UPDATE clockify_settings SET revision = ?", [max - 1]));
  expect(await settings.save({ ...write, expectedRevision: max - 1 })).toEqual({
    ok: true,
    revision: max,
  });
  expect(await settings.save({ ...write, expectedRevision: max })).toEqual(conflict);
  await expect(db.run(sql("UPDATE clockify_settings SET revision = revision + 1"))).rejects.toThrow(
    /CHECK/,
  );
  expect(await settings.load("W", "A")).toEqual({
    generation: write.expectedGeneration,
    revision: max,
    values: write.values,
  });
});

it("checks ranges and nested credentials before writing, and rejects malformed SQL records", async () => {
  const { db, installations, settings } = await memory();
  await expect(
    installations.save({ ...record, webhooks: [{ ...record.webhooks[0], path: " " }] }),
  ).rejects.toThrow(/installation/);
  await expect(installations.save({ ...record, installedAt: 1.2 })).rejects.toThrow(/installedAt/);
  for (const apiUrl of [
    "bad-url",
    "http://other.invalid",
    "https://user@other.invalid",
    "https://api.invalid?query=1",
  ]) {
    await expect(installations.save({ ...record, apiUrl })).rejects.toThrow(/apiUrl/);
  }
  await expect(installations.save({ ...record, backendUrl: "http://127.1" })).rejects.toThrow(
    /backendUrl/,
  );
  await installations.save(record);
  await expect(
    settings.save({
      ...ids,
      expectedGeneration: (await settings.load("W", "A"))!.generation,
      expectedRevision: 0,
      values: { toJSON: () => [] },
    }),
  ).rejects.toThrow(/settings/);
  await db.run(sql("UPDATE clockify_installations SET webhooks_json = '{}'"));
  await expect(installations.load("W", "A")).rejects.toThrow(/installation/);
  await db.run(
    sql(
      "INSERT INTO clockify_settings SELECT workspace_id, addon_id, generation, 1, '[]', 0 FROM clockify_installations",
    ),
  );
  await expect(settings.load("W", "A")).rejects.toThrow(/settings/);
  await db.run(sql("PRAGMA ignore_check_constraints = ON"));
  await db.run(sql("UPDATE clockify_installations SET status = 'UNKNOWN'"));
  await expect(installations.getStatus("W", "A")).rejects.toThrow(/status/);
});

it("uses strict lease and TTL boundaries, including takeover, wrong owners and late cleanup", async () => {
  let time = epoch;
  const options = { now: () => time, completedTtlMs: 1 };
  const { webhookLeases: leases } = await memory(options);
  options.completedTtlMs = 15;
  expect(await leases.claim("k", "a", 1)).toBe(true);
  expect(await leases.claimState("k", "a", 1)).toBe("in_progress");
  expect(await leases.release("k", "b")).toBe(false);
  expect(await leases.complete("k", "b")).toBe(false);
  time++;
  expect(await leases.complete("k", "a")).toBe(false);
  expect(await leases.claimState("k", "b", 1)).toBe("acquired");
  expect(await leases.release("k", "a")).toBe(false);
  expect(await leases.complete("k", "b")).toBe(true);
  expect(await leases.complete("k", "b")).toBe(false);
  expect(await leases.release("k", "b")).toBe(false);
  expect(await leases.claimState("k", "b", 1)).toBe("completed");
  time++;
  expect(await leases.size()).toBe(0);
  expect(await leases.claim("k", "a", 1)).toBe(true);
  expect(await leases.complete("k", "a", 2)).toBe(true);
  time++;
  expect(await leases.size()).toBe(1);
  time++;
  expect(await leases.size()).toBe(0);
  expect(await leases.claim("k", "a", 1)).toBe(true);
  time++;
  expect(await leases.release("k", "a")).toBe(false);
});

it("observes one clock reading when completing with zero retention", async () => {
  let time = epoch;
  const { webhookLeases: leases } = await memory({ now: () => time++, maxCompletedEntries: 0 });
  expect(await leases.claim("k", "a", 3)).toBe(true);
  expect(await leases.complete("k", "a")).toBe(true);
  expect(await leases.size()).toBe(0);
});

it.each([0, 1, 2])(
  "evicts completions in FIFO order at cap %i, including equal timestamps",
  async (maxCompletedEntries) => {
    let time = epoch;
    const { webhookLeases: leases } = await memory({ now: () => time, maxCompletedEntries });
    for (const key of ["one", "two", "three", "running"])
      expect(await leases.claim(key, "worker", 5)).toBe(true);
    const order = ["three", "one", "two"];
    for (const key of order) expect(await leases.complete(key, "worker")).toBe(true);
    expect(await leases.size()).toBe(maxCompletedEntries + 1);
    time += 100_000;
    expect(await leases.size()).toBe(maxCompletedEntries);
    for (const [index, key] of order.entries()) {
      expect(await leases.claimState(key, "next", 1)).toBe(
        index < order.length - maxCompletedEntries ? "acquired" : "completed",
      );
    }
  },
);

it("rejects invalid lease durations without losing the current owner", async () => {
  const { db, webhookLeases: leases } = await memory({ now: () => epoch });
  await expect(createSqliteClockifyStores(":memory:", { maxCompletedEntries: -1 })).rejects.toThrow(
    /maxCompletedEntries/,
  );
  await expect(leases.claim(" ", "owner", 1)).rejects.toThrow(/empty/);
  await expect(leases.claim("key", " ", 1)).rejects.toThrow(/empty/);
  for (const duration of [0.00001, 0, -1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => createClockifyStores(db, { completedTtlMs: duration })).toThrow(/completedTtlMs/);
    await expect(leases.claim("k", "a", duration)).rejects.toThrow(/leaseMs/);
    await expect(leases.claimState("k", "a", duration)).rejects.toThrow(/leaseMs/);
    expect(await leases.claim("k", "a", 1)).toBe(true);
    await expect(leases.complete("k", "a", duration)).rejects.toThrow(/completedTtlMs/);
    expect(await leases.release("k", "a")).toBe(true);
  }
});

it("keeps once deliveries isolated and coalesces a burst into one renewed trailing pass", async () => {
  let time = epoch;
  const { installations, reconcileLeases: leases } = await memory({ now: () => time });
  const input = { ...ids, key: "entry", owner: "a", leaseMs: 5 };
  const other = { ...input, owner: "b" };
  const onceStore = leases.once("W", "A");
  expect(await leases.startReconcile(input)).toBe("missing-installation");
  await expect(onceStore.claim("event", "a", 1)).rejects.toThrow(/installation/);
  await installations.save(record);
  await installations.save({ ...record, workspaceId: "V" });
  const opts = { key: "event", owner: "a", leaseMs: 5, distinguishInProgress: true };
  const execute = (status: number) =>
    runClockifyIdempotentWebhook(onceStore, opts, async () => ({ status }));
  expect(await execute(503)).toMatchObject({ released: true });
  expect(await execute(200)).toMatchObject({ status: "completed" });
  expect(await execute(200)).toEqual({ status: "duplicate", duplicateReason: "completed" });
  expect(await leases.once("V", "A").claim("event", "b", 100)).toBe(true);
  expect(await leases.startReconcile(input)).toBe("acquired");
  time += 4;
  expect(await leases.startReconcile(other)).toBe("dirty");
  expect(await leases.startReconcile(input)).toBe("dirty");
  expect(await leases.finishReconcile(other)).toBe("lost");
  expect(await leases.finishReconcile(input)).toBe("again");
  time++;
  expect(await leases.finishReconcile(input)).toBe("idle");
  expect(await leases.startReconcile(other)).toBe("acquired");
  time += 5;
  expect(await leases.finishReconcile(other)).toBe("lost");
  expect(await leases.startReconcile(input)).toBe("acquired");
  await leases.clearForInstallation("W", "A");
  expect(await leases.finishReconcile(input)).toBe("lost");
  expect(await onceStore.claim("event", "a", 5)).toBe(true);
  expect(await leases.once("V", "A").claim("event", "a", 5)).toBe(false);
});

it("clears pending work without shortening a confirmed reconciliation lease", async () => {
  let time = epoch;
  const { installations, reconcileLeases: leases } = await memory({ now: () => time });
  await installations.save(record);
  const lease = { ...ids, key: "short", owner: "A", leaseMs: 10 };
  expect(await leases.startReconcile(lease)).toBe("acquired");
  expect(await leases.startReconcile({ ...lease, owner: "B" })).toBe("dirty");
  time++;
  expect(await leases.finishReconcile({ ...lease, leaseMs: 2 })).toBe("again");
  time += 8;
  expect(await leases.finishReconcile(lease)).toBe("idle");
});

it.each([0, 1])(
  "refuses webhook claims that wait until expiry plus %i ms for a database lock",
  async (delay) => {
    let time = epoch;
    const { db, installations, webhookLeases, reconcileLeases } = await memory({ now: () => time });
    await installations.save(record);
    const once = reconcileLeases.once("W", "A");
    const lease = { ...ids, key: "entry", owner: "A", leaseMs: 10 };
    const work = vi.fn(async () => ({ status: 200 }));
    let unlock!: () => void;
    const held = db.withMigrationLock!(
      "blocked",
      () =>
        new Promise<void>((resolve) => {
          unlock = resolve;
        }),
    );
    const requests = [
      runClockifyIdempotentWebhook(webhookLeases, lease, work),
      runClockifyIdempotentWebhook(once, { ...lease, distinguishInProgress: true }, work),
      reconcileLeases.startReconcile(lease),
    ];
    time += lease.leaseMs + delay;
    unlock();
    await held;
    await Promise.all(
      requests.map((request) => expect(request).rejects.toThrow(/expired during acquisition/)),
    );
    expect(work).not.toHaveBeenCalled();
    expect(await webhookLeases.claim(lease.key, "B", 10)).toBe(true);
    expect(await once.claim(lease.key, "B", 10)).toBe(true);
    const fresh = { ...lease, owner: "B" };
    expect(await reconcileLeases.startReconcile(fresh)).toBe("acquired");
    expect(await reconcileLeases.startReconcile(lease)).toBe("dirty");
    const lock = db.withMigrationLock!(
      "blocked",
      () =>
        new Promise<void>((resolve) => {
          unlock = resolve;
        }),
    );
    const finish = reconcileLeases.finishReconcile(fresh);
    time += lease.leaseMs;
    unlock();
    await lock;
    expect(await finish).toBe("lost");
  },
);

it("keeps a populated v2 installation usable on another connection and rejects stale saves", async () => {
  const file = temporaryFile();
  const first = createSqliteDatabase(file),
    other = createSqliteDatabase(file);
  onTestFinished(() => {
    first.close();
    other.close();
  });
  const plan = { namespace: CLOCKIFY_SDK_NAMESPACE, migrations: CLOCKIFY_SDK_MIGRATIONS };
  await migrate(first, { ...plan, migrations: plan.migrations.slice(0, 2) });
  await first.atomic([
    sql(`INSERT INTO clockify_installations
      (workspace_id,addon_id,addon_user_id,as_user,api_url,auth_token,installed_at,updated_at)
      VALUES ('W','A','u','u','https://example.invalid','fixture',1,1)`),
    sql(`INSERT INTO clockify_settings VALUES ('W','A',9,'{"prior":true}',3)`),
    sql(defineInstallationTable(appTable)),
    sql("INSERT INTO app_rows VALUES ('W','A','old',3)"),
  ]);
  expect(await migrate(other, plan)).toEqual([3, 4]);
  const { installations, settings } = createClockifyStores(first);
  const before = await settings.load("W", "A");
  expect(before).toEqual({
    generation: expect.stringMatching(/^[a-f0-9-]{36}$/),
    revision: 9,
    values: { prior: true },
  });
  expect(await first.run(sql("SELECT entry_id FROM app_rows"))).toEqual([{ entry_id: "old" }]);
  const write = {
    ...ids,
    expectedGeneration: before!.generation,
    expectedRevision: 9,
    values: { refreshed: true },
  };
  await installations.save(record);
  expect(await settings.save(write)).toEqual({ ok: true, revision: 10 });
  await expect(settings.save({ ...write, expectedGeneration: "" })).rejects.toThrow(
    "expectedGeneration",
  );
  await installations.delete(ids);
  await installations.save(record);
  const current = await settings.load("W", "A");
  expect(current).toMatchObject({ revision: 0, values: {} });
  expect(current?.generation).not.toBe(write.expectedGeneration);
  expect(await settings.save({ ...write, expectedRevision: 0 })).toEqual({
    ok: false,
    reason: "revision-conflict",
  });
  expect(await settings.load("W", "A")).toEqual(current);
  expect(await first.run(sql("SELECT * FROM app_rows"))).toEqual([]);
});

it("retains existing once completions when the migration separates lease modes", async () => {
  const db = createSqliteDatabase(":memory:");
  onTestFinished(db.close);
  const plan = { namespace: CLOCKIFY_SDK_NAMESPACE, migrations: CLOCKIFY_SDK_MIGRATIONS };
  await migrate(db, { ...plan, migrations: plan.migrations.slice(0, 1) });
  await db.run(
    sql(`INSERT INTO clockify_installations
    (workspace_id,addon_id,addon_user_id,as_user,api_url,auth_token,installed_at,updated_at)
    VALUES ('W','A','user','owner','test','fixture',1,1)`),
  );
  await db.run(
    sql(
      "INSERT INTO clockify_installation_webhook_leases VALUES ('W','A','same',NULL,-1,'completed',0,1)",
    ),
  );
  expect(await migrate(db, { ...plan, migrations: plan.migrations.slice(0, 2) })).toEqual([2]);
  expect(
    await db.run(sql("SELECT mode, confirmed_until FROM clockify_installation_webhook_leases")),
  ).toEqual([{ mode: "once", confirmed_until: -1 }]);
  expect(await migrate(db, plan)).toEqual([3, 4]);
  const stores = createClockifyStores(db);
  const lease = { ...ids, key: "same", owner: "A", leaseMs: 10000 };
  const { reconcileLeases: leases } = stores;
  expect(await leases.startReconcile(lease)).toBe("acquired");
  const once = leases.once("W", "A");
  expect(await once.release("same", "A")).toBe(false);
  expect(await once.complete("same", "A")).toBe(false);
  expect(await leases.finishReconcile(lease)).toBe("idle");
  expect(await once.claimState("same", "A", 10000)).toBe("completed");
});
