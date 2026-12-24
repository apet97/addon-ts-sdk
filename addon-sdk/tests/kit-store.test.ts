import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import ts from "typescript";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { InstallationRemoved } from "../src/define/context";
import {
  checkInstallMigrations,
  MAX_DATA_PAGE,
  MAX_DATA_VALUE_BYTES,
  openKit,
  upgradeInstallation,
  type Kit,
} from "../src/define/kit";
import { KIT_COLLECTIONS } from "../src/define/kit-collections";
import { initializeClockifyStores } from "../src/stores/schema";
import { createPostgresDatabase } from "../src/stores/postgres";
import { createSqliteDatabase } from "../src/stores/sqlite";
import { sql, type SqlDatabase } from "../src/stores/sql";
import pg from "pg";
import {
  A1,
  A2,
  expectCleanupObserved,
  expectIsolated,
  expectOldFailuresForgotten,
  expectStaleWritesRefused,
  threeInstallations,
  W1,
  W2,
} from "./kit-isolation";

const W = "0000000000000000000000c3";
const A = "addon-1";
const subject = { id: "job:import", generation: "g1" };

/** One kit with one installation, and a way to remove that installation as uninstall would. */
async function fixture(kind: "memory" | "sqlite") {
  let time = 1_700_000_000_000;
  const now = () => time++;
  if (kind === "memory") {
    const installed = new Set([W + A]);
    const kit = await openKit(undefined, now, async (w, a) => installed.has(w + a));
    return { kit, db: undefined, remove: async () => void installed.delete(W + A) };
  }
  const db = createSqliteDatabase(":memory:");
  const stores = await initializeClockifyStores(db, { now });
  await stores.installations.save({
    workspaceId: W,
    addonId: A,
    installedAt: now(),
    addonUserId: "user",
    asUser: "owner",
    apiUrl: "https://api.example.invalid",
    backendUrl: "https://backend.example.invalid",
    authToken: "installation-fixture",
    webhooks: [],
  });
  const kit = await openKit(db, now, async (w, a) => !!(await stores.installations.load(w, a)));
  return {
    kit,
    db,
    remove: async () => void (await stores.installations.delete({ workspaceId: W, addonId: A })),
  };
}

describe.each(["memory", "sqlite"] as const)("%s kit", (kind) => {
  it("stores JSON values with revisions, conditional writes and pages", async () => {
    const { kit } = await fixture(kind);
    const data = kit.data(W, A);
    expect(await data.put("rows", "b", { n: 1 }, { expectedRevision: 0 })).toEqual({
      ok: true,
      revision: 1,
    });
    expect(await data.put("rows", "b", { n: 9 }, { expectedRevision: 0 })).toEqual({ ok: false });
    expect(await data.put("rows", "b", { n: 2 }, { expectedRevision: 1 })).toEqual({
      ok: true,
      revision: 2,
    });
    expect(await data.put("rows", "b", { n: 3 })).toEqual({ ok: true, revision: 3 });
    expect(await data.get("rows", "b")).toEqual({ key: "b", value: { n: 3 }, revision: 3 });
    expect(await data.get("rows", "missing")).toBeUndefined();
    interface Goal {
      readonly hours: number;
      readonly note?: string;
      readonly days: readonly { readonly day: string }[];
    }
    const goal: Goal = { hours: 32, days: [{ day: "2026-12-04" }] };
    await data.put("goals", "u", goal);
    expect((await data.get<Goal>("goals", "u"))?.value).toEqual(goal);
    // Type checks only: JSON does not keep these.
    void (() => {
      const text: string | undefined = goal.note;
      // @ts-expect-error A Date comes back as text.
      void data.put("goals", "u", { at: new Date(0) });
      // @ts-expect-error A function is lost.
      void data.put("goals", "u", { run: () => 1 });
      // @ts-expect-error A key without a value is lost.
      void data.put("goals", "u", { text });
      // @ts-expect-error A bigint throws.
      void data.put("goals", "u", 1n);
    });
    for (const key of ["a", "x:1", "x:2", "x:3"]) await data.put("rows", key, key);

    expect(await data.list("rows", { prefix: "x:", limit: 2 })).toEqual({
      items: [
        { key: "x:1", value: "x:1", revision: 1 },
        { key: "x:2", value: "x:2", revision: 1 },
      ],
      next: "x:2",
    });
    expect(await data.list("rows", { prefix: "x:", after: "x:2" })).toEqual({
      items: [{ key: "x:3", value: "x:3", revision: 1 }],
    });
    expect((await data.list("rows")).items.map(({ key }) => key)).toEqual([
      "a",
      "b",
      "x:1",
      "x:2",
      "x:3",
    ]);
    expect(await data.list("empty")).toEqual({ items: [] });

    expect(await data.delete("rows", "b", { expectedRevision: 1 })).toBe(false);
    expect(await data.delete("rows", "b", { expectedRevision: 3 })).toBe(true);
    expect(await data.delete("rows", "b")).toBe(false);
    expect(await data.delete("rows", "a")).toBe(true);
  });

  it("keeps the kit's own collections out of the storage of an add-on", async () => {
    const { kit } = await fixture(kind);
    const storage = kit.data(W, A);
    for (const collection of Object.values(KIT_COLLECTIONS)) {
      expect(await kit.own(W, A).put(collection, "k", 1)).toEqual({ ok: true, revision: 1 });
      for (const call of [
        () => storage.get(collection, "k"),
        () => storage.put(collection, "k", 2),
        () => storage.delete(collection, "k"),
        () => storage.list(collection),
      ])
        await expect(call()).rejects.toThrow("Name a collection");
    }
  });

  it("rejects bad names, revisions, values and page sizes", async () => {
    const { kit } = await fixture(kind);
    const data = kit.data(W, A);
    await expect(data.get("", "k")).rejects.toThrow(TypeError);
    await expect(data.get("rows", "")).rejects.toThrow(TypeError);
    await expect(data.put("rows", "k", 1, { expectedRevision: -1 })).rejects.toThrow(
      "expectedRevision",
    );
    await expect(data.delete("rows", "k", { expectedRevision: 1.5 })).rejects.toThrow(
      "expectedRevision",
    );
    await expect(data.put("rows", "k", undefined as never)).rejects.toThrow("JSON value");
    await expect(data.put("rows", "k", "x".repeat(MAX_DATA_VALUE_BYTES))).rejects.toThrow(
      RangeError,
    );
    await expect(data.list("rows", { limit: 0 })).rejects.toThrow(RangeError);
    await expect(data.list("rows", { limit: MAX_DATA_PAGE + 1 })).rejects.toThrow(RangeError);
    if (kind === "sqlite") {
      await expect(data.list("rows", { prefix: 1 as never })).rejects.toThrow("text prefix");
      await expect(data.list("rows", { after: 1 as never })).rejects.toThrow("text cursor");
    }
  });

  it("keeps data versions, webhook failures and job progress per installation", async () => {
    const { kit } = await fixture(kind);
    expect(await kit.dataVersion(W, A)).toBe(0);
    expect(await kit.setDataVersion(W, A, 0, 1)).toBe(true);
    expect(await kit.setDataVersion(W, A, 0, 2)).toBe(false);
    expect(await kit.setDataVersion(W, A, 1, 2)).toBe(true);
    expect(await kit.dataVersion(W, A)).toBe(2);

    const failure = {
      id: "delivery",
      path: "/hook",
      event: "NEW_PROJECT",
      payload: { id: 1 },
      error: "HTTP 500",
      failedAt: 1_700_000_000_005,
    };
    expect(await kit.failedAt(W, A, failure.id)).toBeUndefined();
    await kit.recordFailure(W, A, failure);
    expect(await kit.failures(W, A)).toEqual([{ ...failure, attempts: 1 }]);
    // A later attempt of the same delivery: one row, with the time of the first one.
    await kit.recordFailure(W, A, { ...failure, error: "TypeError", failedAt: 1_700_000_000_009 });
    expect(await kit.failures(W, A)).toEqual([{ ...failure, attempts: 2, error: "TypeError" }]);
    expect(await kit.failedAt(W, A, failure.id)).toBe(failure.failedAt);
    await kit.settleFailure(W, A, "unknown");
    expect(await kit.failures(W, A)).toHaveLength(1);
    await kit.settleFailure(W, A, failure.id);
    expect(await kit.failures(W, A)).toEqual([]);

    await kit.setProgress(W, A, subject, { done: 1 });
    expect(await kit.progress(W, A, subject)).toEqual({ done: 1, updatedAt: expect.any(Number) });
    await kit.setProgress(W, A, subject, { done: 2, total: 4, message: "Halfway" });
    expect(await kit.progress(W, A, subject)).toMatchObject({
      done: 2,
      total: 4,
      message: "Halfway",
    });
    expect(await kit.progress(W, A, { ...subject, generation: "g2" })).toBeUndefined();
    // A stale run of an older generation cannot overwrite the current generation's progress.
    await kit.setProgress(W, A, { ...subject, generation: "g2" }, { done: 1, total: 9 });
    await kit.setProgress(W, A, subject, { done: 3, total: 4 });
    expect(await kit.progress(W, A, { ...subject, generation: "g2" })).toMatchObject({
      done: 1,
      total: 9,
    });
    expect(await kit.progress(W, A, { id: "other", generation: "g1" })).toBeUndefined();
    expect(await kit.installations()).toEqual([[W, A]]);
  });

  it("refuses writes once the installation is gone and leaves nothing after the sweep", async () => {
    const { kit, remove } = await fixture(kind);
    const data = kit.data(W, A);
    await data.put("rows", "k", 1);
    await kit.setProgress(W, A, subject, { done: 1 });
    const failure = {
      id: "f",
      path: "/hook",
      event: "E",
      payload: null,
      error: "",
      failedAt: 1_700_000_000_001,
    };
    await kit.recordFailure(W, A, failure);
    expect(Object.keys(await kit.residual(W, A)).length).toBeGreaterThan(0);

    await remove();
    await expect(data.put("rows", "k", 2)).rejects.toThrow(InstallationRemoved);
    await expect(kit.setDataVersion(W, A, 0, 1)).rejects.toThrow(InstallationRemoved);
    await expect(kit.setProgress(W, A, subject, { done: 2 })).rejects.toThrow(InstallationRemoved);
    await kit.recordFailure(W, A, { ...failure, id: "late" });
    await kit.purge(W, A);
    expect(await kit.residual(W, A)).toEqual({});
    expect(await kit.purge(W, A)).toBe(0);
    expect(await kit.dataVersion(W, A)).toBe(0);
    expect(await kit.failures(W, A)).toEqual([]);
    expect(await data.get("rows", "k")).toBeUndefined();
  });

  it("applies install migrations once, in order, and reports a failure", async () => {
    const { kit, db } = await fixture(kind);
    const seen: string[] = [];
    const report = (version: number, outcome: string) => seen.push(`${version} ${outcome}`);
    const migrations = [
      { version: 1, run: () => void seen.push("run 1") },
      // Another process finishes version 2 while this one runs it.
      {
        version: 2,
        run: async (ctx: { fromVersion: number }) =>
          void (await kit.setDataVersion(W, A, ctx.fromVersion, 2)),
      },
      { version: 3, run: () => Promise.reject(new Error("broken")) },
    ];
    await expect(upgradeInstallation(kit, migrations, db, W, A, report)).rejects.toThrow("broken");
    expect(seen).toEqual(["run 1", "1 applied", "3 failed"]);
    expect(await kit.dataVersion(W, A)).toBe(2);
    expect(await upgradeInstallation(kit, migrations.slice(0, 2), db, W, A)).toEqual([]);
    expect(await upgradeInstallation(kit as Kit, undefined, db, W, A)).toEqual([]);
  });

  it("runs an install migration once when two processes start together", async () => {
    const { kit, db } = await fixture(kind);
    const data = kit.data(W, A);
    await data.put("rates", "ann", { hours: 2 });
    let runs = 0;
    const migrations = [
      {
        version: 1,
        async run() {
          const first = !runs++;
          const { value } = (await data.get<{ hours: number }>("rates", "ann"))!;
          await new Promise((resolve) => setTimeout(resolve, 20));
          if (first) throw new Error("Down");
          await data.put("rates", "ann", { hours: value.hours * 60 });
        },
      },
    ];
    const start = () => upgradeInstallation(kit, migrations, db, W, A);
    // The first one fails. It gives way to the second one at once, and the third one finds the version done.
    const starts = await Promise.allSettled([start(), start(), start()]);
    expect(starts.map(({ status }) => status).sort()).toEqual([
      "fulfilled",
      "fulfilled",
      "rejected",
    ]);
    expect(starts.flatMap((it) => (it.status === "fulfilled" ? it.value : []))).toEqual([1]);
    expect(runs).toBe(2);
    expect((await data.get("rates", "ann"))?.value).toEqual({ hours: 120 });
  });

  it("takes over the migrations of a process that ended, and not those of one that still works", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const { kit, db } = await fixture(kind);
    const runs: string[] = [];
    const start = (name: string, work: () => Promise<unknown>) =>
      upgradeInstallation(kit, [{ version: 1, run: () => (runs.push(name), work()) }], db, W, A);
    let end!: () => void;
    const slow = start("slow", () => new Promise<void>((resolve) => (end = resolve)));
    await vi.advanceTimersByTimeAsync(0);
    const next = start("next", async () => undefined);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(runs).toEqual(["slow"]);
    end();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await Promise.all([slow, next])).toEqual([[1], []]);

    // The claim of a process that ended: nothing renews it.
    await kit.own(W, A).put(KIT_COLLECTIONS.migrations, "claim", { until: Date.now() + 30_000 });
    const later = upgradeInstallation(
      kit,
      [{ version: 2, run: () => void runs.push("later") }],
      db,
      W,
      A,
    );
    await vi.advanceTimersByTimeAsync(29_000);
    expect(runs).toEqual(["slow"]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await later).toEqual([2]);
    expect(runs).toEqual(["slow", "later"]);
  });
});

it("names its own values only in KIT_COLLECTIONS, whose names the storage of an add-on refuses", () => {
  const source = join(import.meta.dirname, "../src");
  const files = globSync("**/*.ts", { cwd: source }).map((path) =>
    ts.createSourceFile(path, readFileSync(join(source, path), "utf8"), 99, true),
  );
  const each = (visit: (node: ts.Node) => void) => {
    const go = (node: ts.Node) => {
      visit(node);
      ts.forEachChild(node, go);
    };
    files.forEach(go);
  };
  const constants = new Set<string>();
  each((node) => {
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isStringLiteral(node.initializer))
      constants.add(node.name.getText());
  });
  const named: string[] = [];
  let own = 0;
  each((node) => {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
    const [collection] = node.arguments;
    const { length } = node.arguments;
    const method = node.expression.name.text;
    // A storage takes a collection and a key. The same methods of a Map or of headers take one argument.
    if (method === "list" ? !length : length < 2 || !["get", "put", "delete"].includes(method))
      return;
    const name = collection.getText();
    if (name.startsWith("KIT_COLLECTIONS.")) own++;
    else if (ts.isStringLiteral(collection) || constants.has(name))
      named.push(`${node.getSourceFile().fileName}: ${node.expression.getText()}(${name}`);
  });
  expect(named).toEqual([]);
  expect(own).toBeGreaterThan(10);
});

it("checks install migrations when the add-on is defined", () => {
  expect(() => checkInstallMigrations(undefined)).not.toThrow();
  expect(() => checkInstallMigrations({} as never)).toThrow("must be an array");
  expect(() =>
    checkInstallMigrations([
      { version: 2, run: () => undefined },
      { version: 1, run: () => undefined },
    ]),
  ).toThrow("increasing order");
  expect(() => checkInstallMigrations([{ version: 0, run: () => undefined }])).toThrow();
});

it("keeps rows that belong to every workspace", async () => {
  const { kit, db, remove } = await fixture("sqlite");
  await db!.atomic([
    sql("CREATE TABLE templates (id INTEGER PRIMARY KEY, workspace_id TEXT, addon_id TEXT)"),
    sql(
      "INSERT INTO templates VALUES (1, NULL, NULL), (2, ?, NULL), (3, ?, ?), (4, 'gone', NULL)",
      [W, W, A],
    ),
  ]);
  const templates = async () =>
    (await db!.run(sql("SELECT id FROM templates ORDER BY id"))).map(({ id }) => id);
  expect(await kit.sweep()).toBe(1);
  expect(await templates()).toEqual([1, 2, 3]);
  expect(await kit.purge(W, A)).toBe(1);
  await remove();
  expect(await kit.sweep()).toBe(1);
  expect(await templates()).toEqual([1]);
  expect(await kit.residual(W, A)).toEqual({});
});

/** The SQLite of the oldest supported Node has no full-text search, so no add-on can have such a table there. */
const fullText = (() => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE VIRTUAL TABLE probe USING fts5(body)");
    return true;
  } catch (error) {
    if (String(error).includes("no such module: fts5")) return false;
    throw error;
  } finally {
    db.close();
  }
})();

it.runIf(fullText)("cleans a full-text table", async () => {
  const { kit, db, remove } = await fixture("sqlite");
  await db!.atomic([
    sql("CREATE VIRTUAL TABLE notes USING fts5(workspace_id UNINDEXED, body)"),
    sql("INSERT INTO notes VALUES (?, 'one'), (?, 'two'), ('gone', 'three')", [W, W]),
  ]);
  expect(await kit.sweep()).toBe(1);
  expect(await db!.run(sql("SELECT body FROM notes ORDER BY body"))).toEqual([
    { body: "one" },
    { body: "two" },
  ]);
  expect(await kit.purge(W, A)).toBe(2);
  await remove();
  expect(await kit.residual(W, A)).toEqual({});
});

it("sweeps the kit tables when the database cannot list its tables", async () => {
  const db = createSqliteDatabase(":memory:");
  const stores = await initializeClockifyStores(db);
  const blind = {
    ...db,
    run: (statement: Parameters<typeof db.run>[0]) =>
      statement.sql.includes("pragma_table_info")
        ? Promise.reject(new Error("no catalog"))
        : db.run(statement),
  };
  const kit = await openKit(blind, Date.now, async () => true);
  await stores.installations.save({
    workspaceId: W,
    addonId: A,
    installedAt: 1,
    addonUserId: "user",
    asUser: "owner",
    apiUrl: "https://api.example.invalid",
    backendUrl: "https://backend.example.invalid",
    authToken: "installation-fixture",
    webhooks: [],
  });
  await kit.data(W, A).put("rows", "k", 1);
  // Residual reads the catalogue to prove cleanup; without it, it cannot, and says so.
  await expect(kit.residual(W, A)).rejects.toThrow("no catalog");
  expect(await kit.purge(W, A)).toBe(1);
  expect(
    await upgradeInstallation(kit, [{ version: 1, run: () => undefined }], blind, W, A),
  ).toEqual([1]);
});

async function postgres(): Promise<SqlDatabase | undefined> {
  const url = process.env.CLOCKIFY_TEST_POSTGRES_URL;
  if (!url) return undefined;
  const schema = "kitiso_" + crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
  onTestFinished(async () => {
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  });
  return createPostgresDatabase(pool);
}

const stores = {
  memory: async () => undefined,
  sqlite: async () => createSqliteDatabase(":memory:"),
  postgres,
} as const;

describe.each(Object.keys(stores) as (keyof typeof stores)[])("%s kit isolation", (kind) => {
  async function open(test: { skip: () => void }) {
    const db = await stores[kind]();
    if (kind === "postgres" && !db) test.skip();
    return threeInstallations(db);
  }

  it("forgets a failed webhook after 30 days", async (test) => {
    const db = await stores[kind]();
    if (kind === "postgres" && !db) test.skip();
    await expectOldFailuresForgotten(db);
  });

  it("keeps rows, versions, progress, settings and failed webhooks to their installation", async (test) => {
    await expectIsolated(await open(test));
  });

  it("refuses a stale handler's writes after a reinstall, so the new installation sees none", async (test) => {
    await expectStaleWritesRefused(await open(test));
  });

  it.skipIf(kind === "memory")(
    "purges child tables first and reports rows tied to the workspace by any column",
    async (test) => {
      await expectCleanupObserved(await open(test));
    },
  );

  it.skipIf(kind === "memory")(
    "sweeps the rows of a removed installation that a failed purge left",
    async (test) => {
      const { kit, db, remove } = await open(test);
      // A child without a workspace column blocks the purge of its parent.
      await db!.run(sql("CREATE TABLE parents (workspace_id TEXT NOT NULL, id TEXT PRIMARY KEY)"));
      await db!.run(
        sql(
          "CREATE TABLE children (id TEXT PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES parents(id))",
        ),
      );
      await db!.run(sql("INSERT INTO parents VALUES (?, ?), (?, ?)", [W1, "p1", W2, "p2"]));
      await db!.run(sql("INSERT INTO children VALUES (?, ?)", ["c1", "p1"]));
      await remove(W1, A1);
      await remove(W1, A2);
      await expect(kit.purge(W1, A1)).rejects.toThrow();
      await expect(kit.sweep()).rejects.toThrow();
      expect(await kit.residual(W1, A1)).toEqual({ parents: 1 });
      await db!.run(sql("DELETE FROM children"));
      expect(await kit.sweep(W2, A1)).toBe(0);
      expect(await kit.sweep()).toBe(1);
      expect(await kit.residual(W1, A1)).toEqual({});
      expect(await kit.residual(W2, A1)).toMatchObject({ parents: 1 });
    },
  );
});
