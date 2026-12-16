import { expect, it, onTestFinished } from "vitest";
import {
  migrate,
  sql,
  sqlInt,
  sqlOptionalInt,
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
    expect(sqlOptionalInt(missing, "revision")).toBeUndefined();
    expect(() => sqlText(missing, "label")).toThrow(/label/);
    expect(() => sqlInt(missing, "revision")).toThrow(/revision/);
  }
  expect(sqlOptionalText("", "label")).toBe("");
  expect(sqlOptionalInt(0, "revision")).toBe(0);
  expect(sqlOptionalInt("-17", "revision")).toBe(-17);
  expect(sqlInt(String(Number.MAX_SAFE_INTEGER), "revision")).toBe(Number.MAX_SAFE_INTEGER);
  for (const invalid of ["1.5", 1.5, " 1", "01", "1e3", "9007199254740992", true]) {
    expect(() => sqlOptionalInt(invalid, "revision")).toThrow(/revision/);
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
  for (const version of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await expect(
      migrate(db, { namespace, migrations: [first, { ...first, version }] }),
    ).rejects.toThrow(/positive integer/);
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
