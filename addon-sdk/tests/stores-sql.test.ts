import { expect, it, onTestFinished, vi } from "vitest";
import { createClockifyStores } from "../src/stores/schema";
import {
  migrate,
  sql,
  sqlInt,
  sqlOptionalText,
  sqlText,
  translatePostgresPlaceholders,
  type SqlDatabase,
} from "../src/stores/sql";
import { createSqliteDatabase } from "../src/stores/sqlite";

it("accepts finite SQL parameters and rejects non-finite numbers before dispatch", () => {
  const params = ["text", null, -1, 0.25];
  expect(sql("SELECT ?, ?, ?, ?", params)).toEqual({ sql: "SELECT ?, ?, ?, ?", params });
  for (const value of [NaN, Infinity, -Infinity]) {
    expect(() => sql("SELECT ?", [value])).toThrow(RangeError);
  }
});

it("distinguishes missing columns from malformed values and preserves empty strings and zero", () => {
  for (const missing of [null, undefined]) {
    expect(sqlOptionalText(missing, "label")).toBeUndefined();
    expect(() => sqlText(missing, "label")).toThrow(/label/);
    expect(() => sqlInt(missing, "revision")).toThrow(/revision/);
  }
  expect(sqlOptionalText("", "label")).toBe("");
  expect(sqlInt(0, "revision")).toBe(0);
  expect(sqlInt("-17", "revision")).toBe(-17);
  expect(sqlInt(String(Number.MAX_SAFE_INTEGER), "revision")).toBe(Number.MAX_SAFE_INTEGER);
  expect(sqlInt(-17n, "revision")).toBe(-17);
  for (const invalid of [
    9007199254740992n,
    "1.5",
    1.5,
    " 1",
    "01",
    "1e3",
    "9007199254740992",
    true,
  ]) {
    expect(() => sqlInt(invalid, "revision")).toThrow(/revision/);
  }
  expect(() => sqlOptionalText(1, "label")).toThrow(/label/);
});

it("numbers PostgreSQL parameters outside quoted text, identifiers and comments", () => {
  const query = `SELECT ?, 'it''s ?' AS "column""?", -- ?
    ? /* ? */ AS value, ? -- ?`;
  expect(translatePostgresPlaceholders(query)).toBe(`SELECT $1, 'it''s ?' AS "column""?", -- ?
    $2 /* ? */ AS value, $3 -- ?`);
  expect(translatePostgresPlaceholders("SELECT ? /* ?")).toBe("SELECT $1 /* ?");
});

it("validates the entire migration plan before calling a database", async () => {
  const unexpected = async () => {
    throw new Error("Unexpected database access");
  };
  const db: SqlDatabase = { dialect: "sqlite", run: unexpected, atomic: unexpected };
  const first = { version: 1, statements: ["SELECT 1"] };
  const namespace = "application";
  await expect(migrate(db, { namespace, migrations: [] })).resolves.toEqual([]);
  await expect(migrate(db, { namespace: "  ", migrations: [first] })).rejects.toThrow(/namespace/);
  for (const version of [0, -1, 1.5, 2147483648]) {
    await expect(
      migrate(db, { namespace, migrations: [first, { ...first, version }] }),
    ).rejects.toThrow(/integer from 1 to 2147483647/);
  }
  await expect(migrate(db, { namespace, migrations: [first, first] })).rejects.toThrow(/Duplicate/);
  await expect(
    migrate(db, { namespace, migrations: [{ version: 1, statements: [] }] }),
  ).rejects.toThrow(/statements/);
});

it("applies mixed SQL migrations in version order on adapters without a migration lock", async () => {
  const connection = createSqliteDatabase({ filename: ":memory:" });
  onTestFinished(connection.close);
  const db: SqlDatabase = {
    dialect: connection.dialect,
    run: connection.run,
    atomic: connection.atomic,
  };
  const migrations = [
    { version: 2, statements: [sql("INSERT INTO items VALUES (?)", ["a?b"])] },
    { version: 1, statements: ["CREATE TABLE items (name TEXT)"] },
  ];
  const plan = { namespace: "application", migrations, now: () => 42 };
  await expect(migrate(db, plan)).resolves.toEqual([1, 2]);
  await expect(migrate(db, plan)).resolves.toEqual([]);
  expect(migrations.map(({ version }) => version)).toEqual([2, 1]);
  expect(await db.run(sql("SELECT * FROM items"))).toEqual([{ name: "a?b" }]);
  expect(
    await db.run(sql("SELECT version, applied_at FROM clockify_migrations ORDER BY version")),
  ).toEqual([
    { version: 1, applied_at: 42 },
    { version: 2, applied_at: 42 },
  ]);
});

it("rejects a second SQL statement before executing or recording any part of a migration", async () => {
  const db = createSqliteDatabase(":memory:");
  onTestFinished(db.close);
  const create = "CREATE TABLE sample (x INT)";
  const index = "CREATE INDEX idx ON sample(x)";
  const namespace = "application";
  const combined = { sql: create + "; /* ; */ -- ?\n" + index, params: [] };
  for (const statements of [[combined.sql], [combined]]) {
    await expect(
      migrate(db, { namespace, migrations: [{ version: 1, statements }] }),
    ).rejects.toThrow(/one SQL statement/);
  }
  await expect(db.run(combined)).rejects.toThrow(/one SQL statement/);
  await expect(
    db.atomic([sql(create), { sql: "INSERT INTO sample VALUES (1); SELECT 1", params: [] }]),
  ).rejects.toThrow(/one SQL statement/);
  expect(await db.run(sql("SELECT name FROM sqlite_master"))).toEqual([]);
  expect(
    await migrate(db, { namespace, migrations: [{ version: 1, statements: [create, index] }] }),
  ).toEqual([1]);
  expect(
    await db.run(sql("SELECT name FROM sqlite_master WHERE tbl_name = 'sample' ORDER BY name")),
  ).toEqual([{ name: "idx" }, { name: "sample" }]);
});

it("ignores separators in quoted SQL and comments and accepts a trailing semicolon", async () => {
  const db = createSqliteDatabase(":memory:");
  onTestFinished(db.close);
  const select = "SELECT 'a'';b' AS [a;b], 1 AS \"c;d\", 2 AS \x60e;f\x60 /* ; */; -- ;\n";
  expect(await db.run(sql(select))).toEqual([{ "a;b": "a';b", "c;d": 1, "e;f": 2 }]);
  for (const text of [
    select + "SELECT 2",
    "SELECT 1; /* tail */ SELECT 2",
    "SELECT 1; 'x'",
    "SELECT 1;\0SELECT 2",
    "-- nothing\n;",
  ]) {
    expect(() => sql(text)).toThrow();
  }
  const pg = "SELECT $tag$?;?$tag$, $$;$$, E'\\';?', ? /* outer /* inner */ ? */; -- ;";
  expect(translatePostgresPlaceholders(pg)).toBe(pg.replace(", ? /*", ", $1 /*"));
  expect(() => translatePostgresPlaceholders(pg + "\rSELECT 1")).toThrow(/one SQL statement/);
  expect(() => translatePostgresPlaceholders("SELECT $$missing;")).toThrow(/dollar quote/);
  expect(() => sql("SELECT 'unclosed;")).toThrow(/quote/);
  expect(translatePostgresPlaceholders("SELECT $1, ?")).toBe("SELECT $1, $1");
});

it("repeats an uninstall that PostgreSQL ends for a deadlock or serialization failure at most three times", async () => {
  for (const [code, attempts] of [
    ["40P01", 3],
    ["40001", 3],
    ["23503", 1],
  ] as const) {
    const failure = Object.assign(new Error("Transaction failed."), { code });
    const atomic = vi.fn<SqlDatabase["atomic"]>().mockRejectedValue(failure);
    const db: SqlDatabase = { dialect: "postgres", run: async () => [{ present: false }], atomic };
    await expect(
      createClockifyStores(db).installations.delete({ workspaceId: "W", addonId: "A" }),
    ).rejects.toBe(failure);
    expect(atomic).toHaveBeenCalledTimes(attempts);
  }
});
