import { sqlInt, type SqlDatabase, type SqlStatement, type SqlRow } from "../stores/sql";

export async function firstRow(db: SqlDatabase, statement: SqlStatement) {
  return (await db.run(statement)).at(0);
}

export function integer(row: SqlRow, field: string): number {
  const value = row[field];
  return sqlInt(typeof value === "bigint" ? String(value) : value, field);
}
