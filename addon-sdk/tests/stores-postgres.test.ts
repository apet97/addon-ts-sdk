import { migrationDigestTests } from "./migration-digests";
import { projectionRowTests } from "./projection-rows";
import { stalledReconciliationTests } from "./reconcile-stalls";
import { createJobStore, migrateJobs } from "../src/jobs";
import { leaseGuard } from "../src/jobs/leases";
import { translatePostgresPlaceholders } from "../src/stores/sql";
import { EventEmitter } from "node:events";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  createClockifyAesGcmTokenCodec,
  wrapClockifyInstallationStoreWithEncryption,
} from "../src/clockify/clockify-installation-store";
import {
  CLOCKIFY_SDK_MIGRATIONS,
  CLOCKIFY_SDK_NAMESPACE,
  createClockifyStores,
  createPostgresClockifyStores,
  createPostgresDatabase,
  defineInstallationTable,
  migrate,
  sql,
} from "../src/stores/postgres";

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
  webhooks: [{ webhookType: "ADDON" as const, path: "/entry", authToken: "webhook-fixture" }],
};

describe("PostgreSQL with independent sessions", () => {
  const connectionString = process.env.CLOCKIFY_TEST_POSTGRES_URL;
  if (!connectionString)
    throw new Error("Set CLOCKIFY_TEST_POSTGRES_URL to an isolated PostgreSQL 16 test database.");
  const config = { connectionString, max: 1, connectionTimeoutMillis: 3000 };
  const pool = new pg.Pool(config);
  const peer = new pg.Pool(config);
  const schema = "test_" + crypto.randomUUID().replaceAll("-", "");
  const db = createPostgresDatabase(pool, { schema });
  const other = createPostgresDatabase(peer, { schema });
  let created = false;

  beforeAll(async () => {
    await pool.query(`CREATE SCHEMA ${schema}`);
    created = true;
    const options = { namespace: CLOCKIFY_SDK_NAMESPACE, migrations: CLOCKIFY_SDK_MIGRATIONS };
    expect((await Promise.all([migrate(db, options), migrate(other, options)])).flat()).toEqual([
      1, 2, 3, 4,
    ]);
  });
  beforeEach(async () => {
    await db.atomic([
      sql("DELETE FROM clockify_installations"),
      sql("DELETE FROM clockify_webhook_leases"),
    ]);
  });
  afterAll(async () => {
    try {
      if (created) await pool.query(`DROP SCHEMA ${schema} CASCADE`);
    } finally {
      await Promise.all([pool.end(), peer.end()]);
    }
  });

  stalledReconciliationTests(async () => {
    await createClockifyStores(db).installations.save(record);
    return db;
  });

  /** A schema for one test. */
  const fresh = async () => {
    const own = "test_" + crypto.randomUUID().replaceAll("-", "");
    await pool.query(`CREATE SCHEMA ${own}`);
    onTestFinished(async () => {
      await pool.query(`DROP SCHEMA ${own} CASCADE`);
    });
    return createPostgresDatabase(pool, { schema: own });
  };
  migrationDigestTests(fresh);
  projectionRowTests(fresh);

  it("gives two namespaces their first digests at once in a database of an earlier kit", async () => {
    const start = (each: typeof db, namespace: string) =>
      migrate(each, { namespace, migrations: [{ version: 1, statements: ["SELECT 1"] }] });
    for (let round = 0; round < 10; round++) {
      await Promise.all([start(db, "addon:first"), start(other, "addon:second")]);
      await db.run(sql("DROP TABLE clockify_migration_digests"));
    }
    await Promise.all([start(db, "addon:first"), start(other, "addon:second")]);
    expect(
      await db.run(
        sql(
          "SELECT namespace FROM clockify_migration_digests WHERE namespace LIKE 'addon:%' ORDER BY namespace",
        ),
      ),
    ).toEqual([{ namespace: "addon:first" }, { namespace: "addon:second" }]);
  });

  it("leaves a same-owner insert after an empty READ COMMITTED renewal read intact", async () => {
    await createClockifyStores(db).installations.save(record);
    await migrateJobs(db);
    const now = () => 100;
    const peer = createJobStore(other, { now });
    const created = await peer.createSubject({ ...ids, id: "empty", kind: "run" });
    if (!created.ok) throw new Error(created.reason);
    let interleaved = false;
    const slow = createPostgresDatabase(
      {
        async connect() {
          const client = await pool.connect();
          return {
            async query(text, values) {
              const result = await client.query(text, values);
              if (/^SELECT .*FROM clockify_job_leases/s.test(text)) {
                expect(result.rows).toEqual([]);
                expect((await client.query("SHOW transaction_isolation")).rows[0]).toEqual({
                  transaction_isolation: "read committed",
                });
                expect(await peer.leaseAcquire(created.subject, "A", 5)).toEqual({ ok: true });
                interleaved = true;
              }
              return result;
            },
            release: (discard) => client.release(discard),
          };
        },
      },
      { schema },
    );
    expect(await createJobStore(slow, { now }).leaseRenew(created.subject, "A", 10)).toEqual({
      ok: false,
      reason: "lost-lease",
    });
    expect(interleaved).toBe(true);
    expect(await peer.leaseHolder(created.subject)).toBe("A");
    expect(await other.run(sql("SELECT expires_at FROM clockify_job_leases"))).toEqual([
      { expires_at: "105" },
    ]);
  });

  it("makes an uninstall wait for an in-flight row claim instead of deadlocking with it", async () => {
    await createClockifyStores(db).installations.save(record);
    await migrateJobs(db);
    const jobs = createJobStore(db, { now: () => epoch });
    const created = await jobs.createSubject({ ...ids, id: "claimed", kind: "run" });
    if (!created.ok) throw new Error(created.reason);
    const { subject } = created;
    expect(await jobs.leaseAcquire(subject, "owner")).toEqual({ ok: true });
    const codes: unknown[] = [];
    const uninstalling = createPostgresDatabase(
      {
        async connect() {
          const client = await pool.connect();
          return {
            query: (text, values) =>
              client.query(text, values).catch((error: { code?: unknown }) => {
                codes.push(error.code);
                throw error;
              }),
            release: (discard) => client.release(discard),
          };
        },
      },
      { schema },
    );
    const claim = new pg.Client({ connectionString });
    await claim.connect();
    try {
      await claim.query(`SET search_path TO ${schema}`);
      await claim.query("BEGIN");
      const lease = leaseGuard(db, subject, "owner", epoch);
      await claim.query(translatePostgresPlaceholders(`SELECT ${lease.sql}`), [...lease.params]);
      const [{ pid }] = (await claim.query("SELECT pg_backend_pid() AS pid")).rows;
      const removal = createClockifyStores(uninstalling).installations.delete(ids);
      removal.catch(() => {});
      await vi.waitFor(
        async () => {
          const { rows } = await peer.query(
            "SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))",
            [pid],
          );
          expect(rows).toEqual([{ waiting: 1 }]);
        },
        { timeout: 5000 },
      );
      await claim.query(
        `INSERT INTO clockify_job_rows
          (subject_id, generation, row_key, workspace_id, addon_id, marker, status, attempt, owner, updated_at)
          VALUES ($1, $2, 'row', $3, $4, 'marker', 'pending', 'unsent', 'owner', $5)`,
        [subject.id, subject.generation, ids.workspaceId, ids.addonId, epoch],
      );
      await claim.query("COMMIT");
      await expect(removal).resolves.toBe("deleted");
    } finally {
      await claim.end();
    }
    expect(codes).toEqual([]);
    for (const table of ["installations", "job_subjects", "job_leases", "job_receipts", "job_rows"])
      expect(await db.run(sql(`SELECT 1 FROM clockify_${table}`))).toEqual([]);
  });

  it("repeats an uninstall that PostgreSQL ends to break a deadlock with a lease taken during it", async () => {
    await createClockifyStores(db).installations.save(record);
    await migrateJobs(db);
    const jobs = createJobStore(other, { now: () => epoch });
    const created = await jobs.createSubject({ ...ids, id: "late", kind: "run" });
    if (!created.ok) throw new Error(created.reason);
    const { subject } = created;
    const { promise: reached, resolve: pause } = Promise.withResolvers<void>();
    const { promise: gate, resolve: open } = Promise.withResolvers<void>();
    const codes: unknown[] = [];
    const uninstalling = createPostgresDatabase(
      {
        async connect() {
          const client = await pool.connect();
          return {
            async query(text, values) {
              if (!codes.length && /^SELECT 1 FROM clockify_job_subjects/.test(text)) {
                pause();
                await gate;
                // PostgreSQL ends the session whose deadlock check runs first after the cycle closes. The
                // uninstall waits first, so with equal timeouts a loaded machine can let its single check
                // pass before the lease holder waits; then the lease holder is ended. A longer check here
                // and a much longer one for the lease holder make the uninstall the session ended.
                await client.query("SET LOCAL deadlock_timeout = '3s'");
              }
              return client.query(text, values).catch((error: { code?: unknown }) => {
                codes.push(error.code);
                throw error;
              });
            },
            release: (discard) => client.release(discard),
          };
        },
      },
      { schema },
    );
    const removal = createClockifyStores(uninstalling).installations.delete(ids);
    removal.catch(() => {});
    await reached;
    expect(await jobs.leaseAcquire(subject, "owner")).toEqual({ ok: true });
    const start = new pg.Client({ connectionString });
    await start.connect();
    try {
      await start.query(`SET search_path TO ${schema}`);
      await start.query("BEGIN");
      await start.query("SET LOCAL deadlock_timeout = '20s'");
      const lease = leaseGuard(db, subject, "owner", epoch);
      await start.query(translatePostgresPlaceholders(`SELECT ${lease.sql}`), [...lease.params]);
      const [{ pid }] = (await start.query("SELECT pg_backend_pid() AS pid")).rows;
      open();
      await vi.waitFor(
        async () => {
          const { rows } = await peer.query(
            "SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))",
            [pid],
          );
          expect(rows).toEqual([{ waiting: 1 }]);
        },
        { timeout: 5000 },
      );
      await start.query("UPDATE clockify_job_subjects SET revision = revision + 1 WHERE id = $1", [
        subject.id,
      ]);
      await start.query("COMMIT");
    } finally {
      await start.end();
    }
    await expect(removal).resolves.toBe("deleted");
    expect(codes).toEqual(["40P01"]);
    for (const table of ["installations", "job_subjects", "job_leases"])
      expect(await db.run(sql(`SELECT 1 FROM clockify_${table}`))).toEqual([]);
  }, 30_000);

  it("uses distinct server connections, translates parameters, and keeps the search path local", async () => {
    const identity = sql(
      "SELECT pg_backend_pid() AS pid, current_schema() AS name, current_setting('transaction_isolation') AS isolation",
    );
    const [[first], [second]] = await Promise.all([db.run(identity), other.run(identity)]);
    expect(first.pid).not.toBe(second.pid);
    expect(first).toMatchObject({ name: schema, isolation: "read committed" });
    expect(second.name).toBe(schema);
    const plain = createPostgresDatabase(pool);
    expect((await plain.run(identity))[0].name).not.toBe(schema);
    expect(await plain.run(sql(`SELECT '?' AS "?", ?::text AS value /* ? */`, ["data?"]))).toEqual([
      { "?": "?", value: "data?" },
    ]);
    expect(() => createPostgresDatabase(pool, { schema: "invalid,public" })).toThrow(/schema/);
  });

  it.each(["run", "atomic"] as const)(
    "rejects %s and goes on when PostgreSQL ends the connection during a statement",
    async (method) => {
      const own = new pg.Pool({ ...config, application_name: `ended-${method}` });
      onTestFinished(() => own.end());
      own.on("error", () => {});
      const ended = createPostgresDatabase(own, method === "atomic" ? { schema } : {});
      const statement = sql("SELECT pg_sleep(10)");
      const running = method === "run" ? ended.run(statement) : ended.atomic([statement]);
      const rejected = expect(running).rejects.toThrow();
      await vi.waitFor(async () => {
        const { rowCount } = await pool.query(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
           WHERE application_name = $1 AND wait_event = 'PgSleep'`,
          [`ended-${method}`],
        );
        expect(rowCount).toBe(1);
      });
      await rejected;
      expect(await ended.run(sql("SELECT 1 AS one"))).toEqual([{ one: 1 }]);
    },
  );

  it("serializes initial ledger creation across different namespaces", async () => {
    const fresh = "test_" + crypto.randomUUID().replaceAll("-", "");
    await pool.query(`CREATE SCHEMA ${fresh}`);
    try {
      const migrations = [pool, peer].map((client, index) => {
        const namespace = `app_${index}`;
        return migrate(createPostgresDatabase(client, { schema: fresh }), {
          namespace,
          migrations: [{ version: 1, statements: [`CREATE TABLE ${namespace} (id INTEGER)`] }],
        });
      });
      expect(await Promise.all(migrations)).toEqual([[1], [1]]);
    } finally {
      await pool.query(`DROP SCHEMA ${fresh} CASCADE`);
    }
  });

  it("holds the namespace advisory lock for the entire migration on one session", async () => {
    const namespace = "test-migration-" + schema;
    const probe = sql("SELECT pg_try_advisory_xact_lock(hashtext(?)) AS acquired", [
      `clockify_sdk_migrate:${namespace}`,
    ]);
    await db.withMigrationLock!(namespace, async (locked) => {
      expect(await other.run(probe)).toEqual([{ acquired: false }]);
      const pid = sql("SELECT pg_backend_pid() AS pid");
      const session = await locked.run(pid);
      expect(await locked.atomic([pid, pid])).toEqual([session, session]);
    });
    expect(await other.run(probe)).toEqual([{ acquired: true }]);
    const insert = "INSERT INTO applied VALUES (1)";
    const migration = {
      namespace,
      migrations: [
        { version: 1, statements: ["CREATE TABLE applied (id INTEGER PRIMARY KEY)", insert] },
      ],
    };
    expect((await Promise.all([migrate(db, migration), migrate(other, migration)])).flat()).toEqual(
      [1],
    );
    await expect(
      migrate(db, {
        namespace,
        migrations: [{ version: 2, statements: ["INSERT INTO applied VALUES (2)", insert] }],
      }),
    ).rejects.toMatchObject({ code: "23505" });
    expect(await other.run(sql("SELECT * FROM applied"))).toEqual([{ id: 1 }]);
    expect(
      await migrate(other, {
        namespace,
        migrations: [{ version: 2, statements: ["INSERT INTO applied VALUES (2)"] }],
      }),
    ).toEqual([2]);
    const largest = { version: 2147483647, statements: ["SELECT 1"] };
    expect(await migrate(db, { namespace, migrations: [largest] })).toEqual([2147483647]);
    await expect(
      migrate(db, { namespace, migrations: [{ ...largest, version: 2147483648 }] }),
    ).rejects.toThrow(/integer from 1 to 2147483647/);
  });

  it("allows one claimant through a race and fences the old owner at exact expiry", async () => {
    let time = epoch;
    const [a, b] = [db, other].map(
      (database) => createClockifyStores(database, { now: () => time }).webhookLeases,
    );
    const race = await Promise.all([a.claimState("k", "a", 1), b.claimState("k", "b", 1)]);
    const winner = race[0] === "acquired" ? "a" : "b";
    expect(race.sort()).toEqual(["acquired", "in_progress"]);
    expect(await b.claim("k", winner, 20)).toBe(false);
    time++;
    expect(await a.claim("k", "successor", 1)).toBe(true);
    expect(await b.release("k", winner)).toBe(false);
    expect(await b.complete("k", winner)).toBe(false);
    expect(await a.complete("k", "successor", 1)).toBe(true);
    expect(await b.claimState("k", "observer", 1)).toBe("completed");
    time++;
    expect(await b.size()).toBe(0);
  });

  it("enforces the FIFO cap under concurrent completions at the same instant", async () => {
    const [a, b] = [db, other].map(
      (database) =>
        createClockifyStores(database, { now: () => epoch, maxCompletedEntries: 1 }).webhookLeases,
    );
    for (const key of ["one", "two", "live"]) expect(await a.claim(key, "a", 10)).toBe(true);
    expect(await Promise.all([a.complete("one", "a"), b.complete("two", "a")])).toEqual([
      true,
      true,
    ]);
    expect(await b.size()).toBe(2);
    const rows = await other.run(
      sql("SELECT lease_key FROM clockify_webhook_leases WHERE completed = 1"),
    );
    expect(rows).toHaveLength(1);
    expect(await a.complete("live", "a")).toBe(true);
    expect(await b.size()).toBe(1);
    expect(await a.claimState("live", "b", 5)).toBe("completed");
  });

  it("keeps the FIFO cap lock of one schema from blocking another schema's completions", async () => {
    const fresh = "test_" + crypto.randomUUID().replaceAll("-", "");
    const timed = new pg.Pool({ ...config, options: "-c lock_timeout=1s" });
    await pool.query(`CREATE SCHEMA ${fresh}`);
    const holder = await peer.connect();
    let blocked: Promise<boolean> | undefined;
    try {
      const options = { now: () => epoch, maxCompletedEntries: 1 };
      const here = createClockifyStores(db, options).webhookLeases;
      const there = (await createPostgresClockifyStores(timed, { ...options, schema: fresh }))
        .webhookLeases;
      expect(await here.claim("one", "a", 10)).toBe(true);
      expect(await there.claim("two", "a", 10)).toBe(true);
      const [{ pid }] = (await pool.query("SELECT pg_backend_pid() AS pid")).rows;
      await holder.query("BEGIN");
      await holder.query(
        `SELECT 1 FROM ${schema}.clockify_webhook_leases WHERE lease_key = 'one' FOR UPDATE`,
      );
      blocked = here.complete("one", "a");
      const blockers = sql("SELECT cardinality(pg_blocking_pids(?)) AS count", [pid]);
      await expect
        .poll(async () => (await createPostgresDatabase(timed).run(blockers))[0].count, {
          timeout: 3000,
        })
        .toBe(1);
      expect(await there.complete("two", "a")).toBe(true);
      await holder.query("COMMIT");
      expect(await blocked).toBe(true);
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
      await blocked?.catch(() => false);
      await pool.query(`DROP SCHEMA ${fresh} CASCADE`);
      await timed.end();
    }
  });

  it("guards the first settings write and each subsequent revision across two clients", async () => {
    const a = await createPostgresClockifyStores(pool, { schema });
    const b = createClockifyStores(other);
    const write = {
      ...ids,
      expectedGeneration: crypto.randomUUID(),
      expectedRevision: 0,
      values: { source: "a" },
    };
    expect(await a.settings.save(write)).toEqual({ ok: false, reason: "missing-installation" });
    await Promise.all([
      a.installations.save(record),
      b.installations.save({ ...record, installedAt: epoch - 1 }),
    ]);
    expect(await b.installations.load("W", "A")).toEqual(record);
    const expectedGeneration = (await b.settings.load("W", "A"))!.generation;
    for (const expectedRevision of [0, 1, 2]) {
      const results = await Promise.all(
        [a, b].map(({ settings }, source) =>
          settings.save({ ...ids, expectedGeneration, expectedRevision, values: { source } }),
        ),
      );
      const revision = expectedRevision + 1;
      expect(results).toEqual(
        expect.arrayContaining([
          { ok: true, revision },
          { ok: false, reason: "revision-conflict" },
        ]),
      );
      expect(await a.settings.load("W", "A")).toEqual({
        generation: expectedGeneration,
        revision,
        values: { source: results.findIndex((r) => r.ok) },
      });
    }
  });

  it("coalesces competing deliveries and renews the owner with a BIGINT deadline", async () => {
    let time = epoch;
    const [a, b] = [db, other].map((connection) =>
      createClockifyStores(connection, { now: () => time }),
    );
    await a.installations.save(record);
    const input = { ...ids, key: "k", owner: "a", leaseMs: 3 };
    const results = await Promise.all([
      a.reconcileLeases.startReconcile(input),
      b.reconcileLeases.startReconcile({ ...input, owner: "b" }),
    ]);
    const owner = results[0] === "acquired" ? "a" : "b";
    expect(results.sort()).toEqual(["acquired", "dirty"]);
    time += 2;
    expect(await b.reconcileLeases.finishReconcile({ ...input, owner })).toBe("again");
    time++;
    expect(await a.reconcileLeases.finishReconcile({ ...input, owner })).toBe("idle");
  });

  it("authenticates stored metadata and commits generation-qualified cascading deletion", async () => {
    const { installations, settings, reconcileLeases } = createClockifyStores(db, {
      now: () => epoch,
    });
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
      await other.run(sql(`UPDATE clockify_installations SET ${edit}`));
      expect(await encrypted.load("W", "A")).toBeNull();
      await encrypted.save(record);
    }
    expect(await encrypted.load("W", "A")).toEqual(record);
    await db.run(
      sql(
        defineInstallationTable({
          name: "notes",
          columnsSql: "content TEXT NOT NULL",
          primaryKeySql: "workspace_id, addon_id",
        }),
      ),
    );
    const insert = sql("INSERT INTO notes VALUES (?, ?, ?)", ["W", "A", "note"]);
    await db.run(insert);
    await settings.save({
      ...ids,
      expectedGeneration: (await settings.load("W", "A"))!.generation,
      expectedRevision: 0,
      values: { enabled: true },
    });
    expect(await reconcileLeases.once("W", "A").claim("event", "a", 100)).toBe(true);
    const children = ["notes", "clockify_settings", "clockify_installation_webhook_leases"].map(
      (table) => sql(`SELECT workspace_id FROM ${table}`),
    );
    expect(await encrypted.delete({ ...ids, installedAt: epoch - 1 })).toBe("stale");
    const before = await other.atomic(children);
    expect(before.map((rows) => rows.length)).toEqual([1, 1, 1]);
    await expect(
      db.atomic([sql("DELETE FROM clockify_installations"), insert]),
    ).rejects.toMatchObject({ code: "23503" });
    expect(await other.atomic(children)).toEqual(before);
    expect(await encrypted.delete({ ...ids, installedAt: epoch })).toBe("deleted");
    expect(await other.atomic(children)).toEqual([[], [], []]);
    expect(await encrypted.delete(record)).toBe("missing");
    await expect(db.run(insert)).rejects.toMatchObject({ code: "23503" });
  });

  it("serializes installation-scoped inserts against a concurrent uninstall", async () => {
    const a = createClockifyStores(db, { now: () => epoch });
    const b = createClockifyStores(other, { now: () => epoch });
    const write = {
      ...ids,
      expectedGeneration: "",
      expectedRevision: 0,
      values: { enabled: true },
    };
    const webhook = { ...ids, owner: "a", key: "entry", leaseMs: 100 };
    for (const start of [
      () => a.settings.save(write),
      () => a.reconcileLeases.startReconcile(webhook),
    ]) {
      await a.installations.save(record);
      write.expectedGeneration = (await a.settings.load("W", "A"))!.generation;
      const [, removed] = await Promise.all([start(), b.installations.delete(record)]);
      expect(removed).toBe("deleted");
      expect(await a.settings.load("W", "A")).toBeNull();
      expect(await db.run(sql("SELECT * FROM clockify_installation_webhook_leases"))).toEqual([]);
    }
  });
});

it.each(["atomic", "migration"])(
  "discards the %s client and preserves both errors if rollback fails",
  async (operation) => {
    const original = new Error("write failed");
    const rollback = new Error("rollback failed");
    const release = vi.fn();
    const query = vi.fn(async (text: string) => {
      if (text === "ROLLBACK") throw rollback;
      if (text === "WRITE") throw original;
      return { rows: [] };
    });
    const db = createPostgresDatabase({ connect: async () => ({ query, release }) });
    const result =
      operation === "atomic"
        ? db.atomic([sql("WRITE")])
        : db.withMigrationLock!("app", async (locked) => {
            await locked.run(sql("WRITE"));
          });
    await expect(result).rejects.toBeInstanceOf(AggregateError);
    await expect(result).rejects.toMatchObject({ cause: original, errors: [original, rollback] });
    expect(query.mock.calls[0][0]).toBe("BEGIN ISOLATION LEVEL READ COMMITTED");
    expect(release).toHaveBeenCalledExactlyOnceWith(true);
  },
);

it("discards a connection if BEGIN fails before the transaction opens", async () => {
  const release = vi.fn();
  const query = vi.fn().mockRejectedValue(new Error("begin failed"));
  const db = createPostgresDatabase({ connect: async () => ({ query, release }) });
  await expect(db.atomic([])).rejects.toThrow("begin failed");
  expect(query).toHaveBeenCalledTimes(1);
  expect(release).toHaveBeenCalledExactlyOnceWith(true);
});

it("listens to the errors of a client while it has the client, and only then", async () => {
  // A lost connection is an `error` of the client. Nobody else listens to one in use, and the process would end.
  for (const method of ["run", "atomic"] as const) {
    const client = Object.assign(new EventEmitter(), {
      release: vi.fn(() => expect(client.listenerCount("error")).toBe(0)),
      query: vi.fn(async (text: string) => {
        if (text !== "SELECT 1") return { rows: [] };
        expect(client.listenerCount("error")).toBe(1);
        throw new Error("Connection terminated unexpectedly");
      }),
    });
    const db = createPostgresDatabase({ connect: async () => client });
    const statement = sql("SELECT 1");
    await expect(method === "run" ? db.run(statement) : db.atomic([statement])).rejects.toThrow(
      "Connection terminated unexpectedly",
    );
    expect(client.release).toHaveBeenCalledOnce();
  }
});
