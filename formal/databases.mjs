import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { source } from "./harness.mjs";

export const dialects = ["sqlite", "postgres", "d1"];
const { sql, migrate } = source("stores/sql");
export const ids = { workspaceId: "W", addonId: "X" };

export function installation(who = "fixture", installedAt = 1) {
  return {
    ...ids,
    installedAt,
    asUser: "fixture",
    addonUserId: "fixture",
    apiUrl: "https://example.invalid",
    backendUrl: "https://backend.example.invalid",
    authToken: who,
    webhooks: [
      { path: "/item", webhookType: "ADDON", authToken: who + "-hook" },
    ],
  };
}

async function sqlite(r, check) {
  const { createSqliteDatabase } = source("stores/sqlite");
  const dir = await mkdtemp(join(tmpdir(), "clockify-formal-"));
  const handles = [];
  try {
    for (let i = 0; i < 2; i++)
      handles.push(createSqliteDatabase(join(dir, "test.sqlite")));
    await check(...handles);
  } finally {
    try {
      for (const db of handles) db.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

async function postgres(r, check) {
  const { default: pg } = await import("pg");
  const { createPostgresDatabase } = source("stores/postgres");
  const connectionString = process.env.CLOCKIFY_TEST_POSTGRES_URL;
  if (!connectionString)
    throw new Error(
      "Set CLOCKIFY_TEST_POSTGRES_URL to an isolated PostgreSQL 16 test database.",
    );
  const schema = "formal_" + crypto.randomUUID().replaceAll("-", "");
  const pools = [0, 1].map(
    () =>
      new pg.Pool({ connectionString, max: 1, connectionTimeoutMillis: 3000 }),
  );
  const [admin] = pools;
  try {
    const version = (await admin.query("SHOW server_version_num")).rows[0]
      .server_version_num;
    r.bounds.postgresVersion = Number(version);
    r.equal(
      "PostgreSQL 16",
      ["server_version_num"],
      Math.floor(Number(version) / 10000),
      16,
    );
    await admin.query(`CREATE SCHEMA ${schema}`);
    try {
      const dbs = pools.map((pool) => createPostgresDatabase(pool, { schema }));
      const identity = sql(
        "SELECT current_schema() AS name, pg_backend_pid() AS pid",
      );
      const sessions = await Promise.all(
        dbs.map(async (db) => (await db.run(identity))[0]),
      );
      if (!sessions.every((row) => row.name === schema))
        throw Error("PostgreSQL test schema was not selected");
      r.equal(
        "independent PostgreSQL sessions",
        ["connect A and B"],
        new Set(sessions.map((row) => row.pid)).size,
        2,
      );
      await check(...dbs);
    } finally {
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      const result = await admin.query(
        "SELECT 1 FROM pg_namespace WHERE nspname = $1",
        [schema],
      );
      r.bounds.postgresSchemaCleaned = result.rowCount === 0;
      r.equal(
        "temporary schema removed",
        ["drop schema", "query pg_namespace"],
        result.rowCount,
        0,
      );
    }
  } finally {
    await Promise.all(pools.map((pool) => pool.end()));
  }
}

async function d1(r, check) {
  const { Miniflare, convertV4MiniflareOptions } = await import("miniflare");
  const { createD1Database } = source("stores/d1");
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: "clockify-formal" },
    }),
  );
  try {
    const binding = await mf.getD1Database("DB");
    await check(createD1Database(binding), createD1Database(binding));
  } finally {
    await mf.dispose();
  }
}

const backends = { sqlite, postgres, d1 };

export async function forEachStore(r, check, { memory = true } = {}) {
  const { createClockifyStores, initializeClockifyStores } =
    source("stores/schema");
  const { InMemoryClockifyIdempotencyLeaseStore } = source(
    "clockify/clockify-webhook-idempotency",
  );
  r.bounds.dialects = [];
  for (const dialect of memory ? ["memory", ...dialects] : dialects) {
    const clock = { time: 1700000000000, now: () => clock.time };
    if (dialect === "memory") {
      const { openStores } = source("define/storage");
      const stores = await openStores({ store: "memory" }, clock);
      const first = {
        ...stores,
        webhookLeases: new InMemoryClockifyIdempotencyLeaseStore(clock.now),
      };
      await check({ dialect, clock, first, second: first });
    } else {
      await backends[dialect](r, async (db, other) => {
        const first = await initializeClockifyStores(db, clock);
        const second = createClockifyStores(other, clock);
        await check({ dialect, clock, first, second });
      });
    }
    r.bounds.dialects.push(dialect);
  }
}

export async function verifyDialect(r, dialect) {
  r.bounds.dialects = [dialect];
  await backends[dialect](r, async (db, other) => {
    const migration = {
      namespace: "formal",
      migrations: [
        {
          version: 1,
          statements: ["CREATE TABLE probe (id INTEGER PRIMARY KEY)"],
        },
        { version: 2, statements: ["INSERT INTO probe VALUES (1)"] },
      ],
    };
    const applied = await Promise.all(
      [db, other].map((handle) => migrate(handle, migration)),
    );
    r.equal(
      "one writer applies each migration",
      [dialect, "concurrent migration"],
      applied.flat(),
      [1, 2],
    );
    for (const [writer, reader] of [
      [db, other],
      [other, db],
    ]) {
      const rejected = await writer
        .atomic([2, 1].map((id) => sql("INSERT INTO probe VALUES (?)", [id])))
        .then(
          () => false,
          () => true,
        );
      const rows = await reader.run(sql("SELECT id FROM probe ORDER BY id"));
      r.equal(
        "failed batch rolls back across handles",
        [dialect, "insert new then duplicate"],
        [rejected, rows.map((row) => row.id)],
        [true, [1]],
      );
      r.count("rollback cases");
    }
    const next = await migrate(other, {
      namespace: migration.namespace,
      migrations: [
        ...migration.migrations,
        { version: 3, statements: ["INSERT INTO probe VALUES (3)"] },
      ],
    });
    const versions = await other.run(
      sql(
        "SELECT version FROM clockify_migrations WHERE namespace = ? ORDER BY version",
        ["formal"],
      ),
    );
    r.equal(
      "migration lock released",
      [dialect, "migrate from the second handle", "inspect ledger"],
      [next, versions.map((row) => row.version)],
      [[3], [1, 2, 3]],
    );
    await settingsUpgrade(r, dialect, db, other);
  });
}

async function settingsUpgrade(r, dialect, db, other) {
  const {
    CLOCKIFY_SDK_MIGRATIONS,
    CLOCKIFY_SDK_NAMESPACE,
    createClockifyStores,
  } = source("stores/schema");
  const plan = {
    namespace: CLOCKIFY_SDK_NAMESPACE,
    migrations: CLOCKIFY_SDK_MIGRATIONS,
  };
  await migrate(db, { ...plan, migrations: plan.migrations.slice(0, 2) });
  await db.atomic([
    sql(`INSERT INTO clockify_installations
         (workspace_id, addon_id, addon_user_id, as_user, api_url, auth_token, installed_at, updated_at)
       VALUES ('W','X','user','user','https://example.invalid','fixture',1,1),
              ('V','X','user','user','https://example.invalid','fixture',1,1)`),
    sql(`INSERT INTO clockify_settings VALUES ('W','X',8,'{"saved":true}',2)`),
  ]);
  const v3 = { ...plan, migrations: plan.migrations.slice(0, 3) };
  const migrated = await migrate(other, v3);
  const { settings, installations } = createClockifyStores(db);
  const { generation } = await settings.load("W", "X");
  const control = await settings.load("V", "X");
  const uuid =
    /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;
  await installations.save(installation("refreshed", 2));
  r.equal(
    "settings upgrade preserves values and assigns stable distinct UUIDs",
    [dialect, "populate v2", "upgrade", "refresh"],
    [
      migrated,
      uuid.test(generation),
      uuid.test(control.generation),
      generation !== control.generation,
      await settings.load("W", "X"),
      control.revision,
      await migrate(db, v3),
    ],
    [
      [3],
      true,
      true,
      true,
      { generation, revision: 8, values: { saved: true } },
      0,
      [],
    ],
  );
  const invalid = await other
    .run(
      sql(
        "UPDATE clockify_settings SET generation = ? WHERE workspace_id = 'W'",
        [control.generation],
      ),
    )
    .then(
      () => false,
      (error) => error.code === "23503" || /FOREIGN KEY/i.test(error.message),
    );
  r.equal(
    "settings foreign key rejects another installation generation",
    [dialect, "swap generations"],
    [
      invalid,
      await settings.save({
        ...ids,
        expectedGeneration: generation,
        expectedRevision: 8,
        values: { saved: false },
      }),
    ],
    [true, { ok: true, revision: 9 }],
  );

  await db.atomic([
    sql(
      "ALTER TABLE clockify_installation_webhook_leases DROP COLUMN confirmed_until",
    ),
    sql(`INSERT INTO clockify_installation_webhook_leases
         (workspace_id, addon_id, lease_key, owner, expires_at, status, dirty, updated_at, mode)
       VALUES ('W','X','same',NULL,-1,'completed',0,1,'once'),
              ('W','X','same','A',10,'running',1,1,'reconcile'),
              ('W','X','pending','B',12,'running',0,1,'once')`),
  ]);
  const upgrades = await Promise.all(
    [db, other].map((handle) => migrate(handle, plan)),
  );
  const leases = await db.run(
    sql(`SELECT mode, owner, expires_at, confirmed_until, dirty
         FROM clockify_installation_webhook_leases ORDER BY expires_at`),
  );
  r.equal(
    "the legacy webhook upgrade preserves both modes and confirms each existing deadline",
    [
      dialect,
      "populate legacy v3",
      "race two upgrades",
      "check rows",
      "repeat",
    ],
    [
      upgrades.flat(),
      leases.map((row) => [
        row.mode,
        row.owner,
        Number(row.expires_at),
        Number(row.confirmed_until),
        Number(row.dirty),
      ]),
      await migrate(other, plan),
    ],
    [
      [4],
      [
        ["once", null, -1, -1, 0],
        ["reconcile", "A", 10, 10, 1],
        ["once", "B", 12, 12, 0],
      ],
      [],
    ],
  );
}
