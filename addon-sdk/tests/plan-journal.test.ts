import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { createClockifyLag } from "@apet97/clockify115-sdk/lag";
import { resolveMutation, type PlanJournal } from "@apet97/clockify115-sdk/plan";
import { createClockifyEmulator } from "@apet97/clockify115-testkit/emulator";
import pg from "pg";
import { afterAll, describe, expect, it, onTestFinished } from "vitest";
import { migratePlanJournal, sqlPlanJournal } from "../src/jobs";
import { createPostgresDatabase } from "../src/stores/postgres";
import {
  CLOCKIFY_SDK_MIGRATIONS,
  CLOCKIFY_SDK_NAMESPACE,
  createClockifyStores,
  createSqliteDatabase,
  migrate,
} from "../src/stores/sqlite";
import { sql, type SqlDatabase } from "../src/stores/sql";

const lag = createClockifyLag({ scale: 0 });

async function installed(db: SqlDatabase, workspaceId: string) {
  await migrate(db, { namespace: CLOCKIFY_SDK_NAMESPACE, migrations: CLOCKIFY_SDK_MIGRATIONS });
  await migratePlanJournal(db);
  await createClockifyStores(db).installations.save({
    workspaceId,
    addonId: "addon",
    installedAt: 1,
    addonUserId: "user",
    asUser: "owner",
    apiUrl: "https://api.example.invalid",
    backendUrl: "https://backend.example.invalid",
    authToken: "installation-fixture",
    webhooks: [],
  });
}

function sqlite() {
  const directory = mkdtempSync(join(tmpdir(), "plan-journal-"));
  const file = join(directory, "addon.db");
  const first = createSqliteDatabase(file);
  const second = createSqliteDatabase(file);
  onTestFinished(() => {
    first.close();
    second.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return Promise.resolve({ first, second });
}

const pools: pg.Pool[] = [];
afterAll(async () => {
  await Promise.all(pools.map((pool) => pool.end()));
});

async function postgres() {
  const connectionString = process.env.CLOCKIFY_TEST_POSTGRES_URL;
  if (!connectionString)
    throw new Error("Set CLOCKIFY_TEST_POSTGRES_URL to an isolated PostgreSQL 16 test database.");
  const config = { connectionString, max: 2, connectionTimeoutMillis: 3000 };
  const [a, b] = [new pg.Pool(config), new pg.Pool(config)];
  pools.push(a, b);
  const schema = "plan_" + crypto.randomUUID().replaceAll("-", "");
  await a.query(`CREATE SCHEMA ${schema}`);
  onTestFinished(async () => {
    await a.query(`DROP SCHEMA ${schema} CASCADE`);
  });
  return {
    first: createPostgresDatabase(a, { schema }),
    second: createPostgresDatabase(b, { schema }),
  };
}

describe.each([
  ["SQLite", sqlite],
  ["PostgreSQL", postgres],
])("the add-on plan journal on %s", (_name, open) => {
  // TLA-TS-01 V1: the read-back offers the one new match as a candidate and never adopts it on its
  // own; the caller adopts it, and the plan then goes on. Nothing is sent twice.
  it("lets two workers share one journal: an uncertain create is read back and nothing is sent twice", async () => {
    const { first, second } = await open();
    const local = createClockifyEmulator({ rateLimit: false });
    await installed(first, local.workspaceId);
    const client = createClockifyClient({
      apiKey: "offline",
      fetch: local.fetch,
      retryPolicy: false,
    });
    const ws = client.workspace(local.workspaceId).withContext({ userId: local.userId });
    const plan = await ws.plan([
      { action: "projects.create", key: "alpha", body: { name: "Alpha" } },
      { action: "clients.create", key: "acme", body: { name: "Acme" } },
    ]);
    local.inject({ kind: "disconnect-after-write", operation: "projects.create", remaining: 1 });
    const journals: PlanJournal[] = [first, second].map((db) =>
      sqlPlanJournal(db, { workspaceId: local.workspaceId, addonId: "addon" }),
    );
    const results = await Promise.all(
      journals.map((journal) => ws.apply(plan, { budget: 2, journal, lag })),
    );
    const writes = () => local.requests.filter((request) => request.method !== "GET");
    // Only the project was sent; both workers stop at its reconcile, so the client waits.
    expect(writes()).toHaveLength(1);
    const alpha = local.state.projects.filter((row) => row.name === "Alpha");
    expect(alpha).toHaveLength(1);
    const again = await ws.apply(plan, { budget: 2, journal: journals[1]!, lag });
    const row = again.results[0]!;
    expect(row).toMatchObject({ key: "alpha", status: "reconcile", candidate: alpha[0]!.id });
    expect(writes()).toHaveLength(1);
    expect(
      results.flatMap((result) => result.results).some((r) => r.candidate === alpha[0]!.id),
    ).toBe(true);
    await resolveMutation(journals[0]!, row.journalKey, row.record!, {
      outcome: "applied",
      entityId: row.candidate!,
    });
    expect(await ws.apply(plan, { budget: 2, journal: journals[0]!, lag })).toMatchObject({
      complete: true,
      skipped: 1,
      applied: 1,
    });
    const settled = await ws.apply(plan, { budget: 2, journal: journals[1]!, lag, report: true });
    expect(settled).toMatchObject({ complete: true, skipped: 2 });
    expect(settled.report).toMatchObject({ converged: true, counts: { match: 2 } });
    expect(writes()).toHaveLength(2);
  });

  it("refuses a stale revision and removes the journal with the installation", async () => {
    const { first } = await open();
    await installed(first, "workspace");
    const journal = sqlPlanJournal(first, { workspaceId: "workspace", addonId: "addon" });
    const pending = { revision: 1, fingerprint: "f", state: "pending" as const };
    expect(await journal.compareAndSet("k", undefined, pending)).toBe(true);
    expect(await journal.compareAndSet("k", undefined, pending)).toBe(false);
    expect(await journal.compareAndSet("k", 7, { ...pending, revision: 8 })).toBe(false);
    const committed = { ...pending, revision: 2, state: "committed" as const, entityId: "e" };
    expect(await journal.compareAndSet("k", 1, committed)).toBe(true);
    expect(await journal.read("k")).toEqual(committed);
    const other = sqlPlanJournal(first, { workspaceId: "workspace", addonId: "other" });
    expect(await other.read("k")).toBeUndefined();
    await first.run(
      sql("DELETE FROM clockify_installations WHERE workspace_id = ?", ["workspace"]),
    );
    expect(await journal.read("k")).toBeUndefined();
  });
});
