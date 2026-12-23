import { rmSync } from "node:fs";
import { resolve } from "node:path";
import { createSqliteDatabase } from "../src/stores/sqlite";
import { createPostgresDatabase } from "../src/stores/postgres";
import { Pool } from "pg";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import {
  createJobRunner,
  createJobStore,
  job,
  defineJobStates,
  type JobMove,
  migrateJobs,
  STANDARD_JOB_STATES,
} from "../src/jobs";
import { sql, type SqlDatabase } from "../src/stores/sql";
import { barrier, jobDatabaseTests, type Connections } from "./job-database-tests";

describe("job states", () => {
  it("rejects repair targets that the running state cannot reach", () => {
    const table = STANDARD_JOB_STATES;
    expect(() =>
      defineJobStates({
        ...table,
        kinds: { run: { ...table.kinds.run, interrupted: "idle" } },
      }),
    ).toThrow(/running -> idle/);
  });

  it("preserves declared moves and preset operations in the public types", () => {
    const preset = job({
      id: "audit",
      uses: ["projects.list"],
      concurrency: "one-per-workspace",
      run: () => 1,
    });
    expectTypeOf(preset.uses).items.toEqualTypeOf<"projects.list">();
    expect(preset.states.oneOpenPerWorkspace).toBe(true);
    type Move = JobMove<typeof STANDARD_JOB_STATES>;
    const start = { subjectId: "id", from: "idle", to: "running", expectedRevision: 0 } as const;
    expectTypeOf(start).not.toExtend<Move>();
    expectTypeOf({
      ...start,
      from: "running",
      to: "interrupted",
      expectedOwner: "worker",
    } as const).toExtend<Move>();
    expectTypeOf({ ...start, to: "failed" } as const).not.toExtend<Move>();
  });

  it("refuses custom states on a preset even through a variable or prototype", () => {
    const spec = { id: "sync", concurrency: "parallel", run: () => true } as const;
    const states = { ...STANDARD_JOB_STATES, oneOpenPerWorkspace: { job: "sync" } };
    const bypass = { ...spec, states };
    // @ts-expect-error Presets reject user-provided states at compile time and runtime.
    expect(() => job(bypass)).toThrow(TypeError);
    expect(() => job(Object.assign(Object.create({ states }), spec))).toThrow(/states/);
    expect(job({ ...spec, states: undefined }).states.oneOpenPerWorkspace).toBe(false);
  });

  it("refuses a memory store or invalid job bounds before any work starts", async () => {
    const unsupported = { dialect: "memory" } as unknown as SqlDatabase;
    expect(() => createJobRunner(unsupported)).toThrow(/SQL/);
    expect(() => job({ id: " ", run: () => 1 })).toThrow(/ID/);
    const db = { dialect: "sqlite", run: vi.fn(), atomic: vi.fn() } as const;
    for (const [name, value] of Object.entries({
      leaseMs: 0,
      maxConcurrentJobs: -1,
      maxConcurrentRows: 33,
      maxQueuedRows: -1,
      renewIntervalMs: NaN,
      shutdownWaitMs: 2 ** 31,
    })) {
      expect(() => createJobRunner(db, { [name]: value })).toThrow(name);
    }
    // The lease would end before its first renewal.
    const lapsing = { leaseMs: 5_000, renewIntervalMs: 5_000 };
    expect(() => createJobRunner(db, lapsing)).toThrow(
      /renewIntervalMs \(5000\).+leaseMs \(5000\)/,
    );
    expect(() => createJobRunner(db, { ...lapsing, autoRenew: false })).not.toThrow();
    const store = createJobStore(db, { now: () => NaN });
    await expect(store.leaseRenew("task", "owner")).rejects.toThrow("expiresAt");
    expect(db.run).not.toHaveBeenCalled();
  });

  const { moves, kinds } = STANDARD_JOB_STATES;
  const run = (fields: Partial<typeof kinds.run> | Record<string, unknown>) => ({
    kinds: { run: { ...kinds.run, ...fields } },
  });
  it.each([
    [{ states: [] }, /states/i],
    [{ states: ["idle", "idle"] }, /idle/],
    [{ initial: "other" }, /other/],
    [{ open: ["other"] }, /other/],
    [{ moves: { ...moves, unknown: ["idle"] } }, /unknown/],
    [{ moves: { ...moves, idle: ["unknown"] } }, /unknown/],
    [{ moves: { idle: [] } }, /running/],
    [{ moves: { ...moves, idle: [] } }, /idle -> running/],
    [{ kinds: {} }, /kind/i],
    [{ oneOpenPerWorkspace: ["noJob"] }, /noJob/],
    [run({ from: [] }), /run/],
    [run({ from: "idle" }), /run.from/],
    [{ initial: "running" }, /initial state/],
    [
      { oneOpenPerWorkspace: true, open: ["idle", "succeeded", "interrupted"] },
      /running state open/,
    ],
    [{ oneOpenPerWorkspace: ["run"], open: ["idle", "failed"] }, /running state open/],
    [
      { oneOpenPerWorkspace: { job: "import" }, open: ["idle", "interrupted"] },
      /running state open/,
    ],
    [run({ from: ["start"] }), /start/],
    [run({ running: "unknown" }), /unknown/],
    [run({ succeeded: "running" }), /running/],
    [
      {
        states: [...STANDARD_JOB_STATES.states, "syncing"],
        moves: { ...moves, syncing: ["succeeded"] },
        kinds: {
          run: { ...kinds.run, succeeded: "syncing" },
          sync: { ...kinds.run, running: "syncing" },
        },
      },
      "Job run cannot use the running state syncing as its succeeded state. Pick a state that no job kind runs in.",
    ],
    [run({ failed: "missing" }), /missing/],
    [run({ interrupted: "missing" }), /missing/],
  ] as const)("rejects an inconsistent declaration %j", (fields, error) => {
    expect(() => defineJobStates({ ...STANDARD_JOB_STATES, ...fields })).toThrow(error);
  });
});

it.each([false, true])(
  "can close SQLite immediately after draining a paused start (create = %s)",
  async (create) => {
    const db = createSqliteDatabase(":memory:");
    const ids = { workspaceId: "ws", addonId: "addon" };
    const paused = barrier(),
      resume = barrier();
    const pause = async () => {
      paused.resolve();
      await resume.promise;
    };
    await migrateJobs(db);
    await db.run(
      sql(`INSERT INTO clockify_installations
    (workspace_id,addon_id,addon_user_id,as_user,api_url,auth_token,installed_at,updated_at)
    VALUES ('ws','addon','u','u','test','test',1,1)`),
    );
    const runner = createJobRunner(
      {
        ...db,
        async run(statement) {
          const result = await db.run(statement);
          if (!create && statement.sql.startsWith("INSERT INTO clockify_job_leases")) await pause();
          return result;
        },
        async atomic(batch) {
          if (create && batch.some((q) => q.sql.includes("INSERT INTO clockify_job_receipts")))
            await pause();
          return db.atomic(batch);
        },
      },
      { shutdownWaitMs: 1000 },
    );
    if (!create) await runner.store.createSubject({ ...ids, id: "task", kind: "run" });
    const run = vi.fn();
    const start = runner.start({
      subjectId: "task",
      kind: "run",
      create: create ? ids : undefined,
      run,
    });
    await Promise.race([paused.promise, start]);
    const stop = runner.shutdown();
    setImmediate(resume.resolve);
    await stop;
    db.close();
    expect(await start).toEqual({ status: "refused", reason: "shutting-down" });
    expect(run).not.toHaveBeenCalled();
  },
);

function sqlite(): Connections {
  const path = resolve(`.jobs-${crypto.randomUUID()}.sqlite`);
  const first = createSqliteDatabase(path);
  const second = createSqliteDatabase(path);
  return {
    first,
    second,
    close() {
      first.close();
      second.close();
      rmSync(path);
    },
  };
}

async function postgres(): Promise<Connections> {
  const schema = "jobs_" + crypto.randomUUID().replaceAll("-", "");
  const connectionString = process.env.CLOCKIFY_TEST_POSTGRES_URL;
  if (!connectionString)
    throw new Error("Set CLOCKIFY_TEST_POSTGRES_URL to an isolated PostgreSQL 16 test database.");
  const config = {
    connectionString,
    max: 1,
    options: `-c search_path=${schema}`,
    connectionTimeoutMillis: 3000,
  };
  const pool = new Pool(config);
  const created = pool.query(`CREATE SCHEMA ${schema}`);
  const peer = new Pool(config);
  async function close() {
    try {
      await created;
      await pool.query(`DROP SCHEMA ${schema} CASCADE`);
    } finally {
      await Promise.all([pool.end(), peer.end()]);
    }
  }
  try {
    await created;
    const first = createPostgresDatabase(pool);
    const second = createPostgresDatabase(peer);
    const identity = sql("SELECT pg_backend_pid() AS pid, current_schema() AS name");
    const [[a], [b]] = await Promise.all([first.run(identity), second.run(identity)]);
    expect([a.name, b.name]).toEqual([schema, schema]);
    expect(a.pid).not.toBe(b.pid);
    return { first, second, close };
  } catch (error) {
    await close();
    throw error;
  }
}

describe("SQLite job database", () => jobDatabaseTests(sqlite));
describe("PostgreSQL job database", () => jobDatabaseTests(postgres));
