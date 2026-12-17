import {
  firstRow,
  sql,
  sqlInt,
  sqlOptionalText,
  sqlText,
  type SqlDatabase,
  type SqlStatement,
} from "@apet97/clockify-addon-sdk/stores/sql";
import type { Entry, Mapping } from "./rows.js";

const ROWS_PER_INSERT = 100;

export type ImportStatus =
  "previewed" | "importing" | "completed" | "cancelled" | "failed";

export type Outcome =
  "invalid" | "exists" | "pending" | "created" | "rejected" | "uncertain";

/** One import of one installation. */
export interface ImportRef {
  readonly workspaceId: string;
  readonly addonId: string;
  readonly importId: string;
}

/** A data row as a preview stores it. */
export type StoredRow =
  | {
      readonly row: number;
      readonly outcome: "invalid";
      readonly problem: string;
    }
  | {
      readonly row: number;
      readonly outcome: "pending";
      readonly entry: Entry;
      readonly mapping: Mapping;
    }
  | {
      readonly row: number;
      readonly outcome: "exists";
      readonly entry: Entry;
      readonly mapping: Mapping;
      readonly entryId: string;
    };

/** A stored row that waits for a write or for a read-back. */
export interface WriteRow {
  readonly rowNumber: number;
  readonly attempt: number;
  readonly entry: Entry;
}

/** A stored row as the page shows it. */
export interface ShownRow {
  readonly rowNumber: number;
  readonly outcome: Outcome;
  readonly mapping?: Mapping;
  readonly problem?: string;
}

/** An import as the page lists it. */
export interface ShownImport {
  readonly importId: string;
  readonly createdAt: number;
  readonly status: ImportStatus;
  readonly message?: string;
}

/** The store of an installation. The spec declares a SQL store, so the runtime always supplies one. */
export function database(db: SqlDatabase | undefined): SqlDatabase {
  if (!db) throw new Error("The add-on runs only with its SQL store.");
  return db;
}

const OF_IMPORT = "workspace_id = ? AND addon_id = ? AND import_id = ?";

function ids({ workspaceId, addonId, importId }: ImportRef) {
  return [workspaceId, addonId, importId];
}

function marks(values: readonly unknown[]) {
  return values.map(() => "?").join(", ");
}

/** Store a preview and its rows. A new preview replaces the preview that did not start. */
export function storePreview(
  ref: ImportRef,
  createdAt: number,
  rows: readonly StoredRow[],
): SqlStatement[] {
  const inserts: SqlStatement[] = [];
  for (let first = 0; first < rows.length; first += ROWS_PER_INSERT) {
    const chunk = rows.slice(first, first + ROWS_PER_INSERT);
    inserts.push(
      sql(
        "INSERT INTO csv_import_rows (workspace_id, addon_id, import_id, row_number, entry, mapping, outcome, attempt, entry_id, problem) VALUES " +
          chunk.map(() => "(?, ?, ?, ?, ?, ?, ?, 1, ?, ?)").join(", "),
        chunk.flatMap((row) => [
          ...ids(ref),
          row.row,
          row.outcome === "invalid" ? null : JSON.stringify(row.entry),
          row.outcome === "invalid" ? null : JSON.stringify(row.mapping),
          row.outcome,
          row.outcome === "exists" ? row.entryId : null,
          row.outcome === "invalid" ? row.problem : null,
        ]),
      ),
    );
  }
  return [
    sql(
      "DELETE FROM csv_imports WHERE workspace_id = ? AND addon_id = ? AND status = 'previewed'",
      [ref.workspaceId, ref.addonId],
    ),
    sql(
      "INSERT INTO csv_imports (workspace_id, addon_id, import_id, created_at, status) VALUES (?, ?, ?, ?, 'previewed')",
      [...ids(ref), createdAt],
    ),
    ...inserts,
  ];
}

/** The newest imports of an installation, or only those with these statuses. */
export async function newest<const S extends ImportStatus = ImportStatus>(
  db: SqlDatabase,
  installation: { readonly workspaceId: string; readonly addonId: string },
  limit: number,
  statuses?: readonly S[],
): Promise<(ShownImport & { readonly status: S })[]> {
  const rows = await db.run(
    sql(
      `SELECT import_id, created_at, status, message FROM csv_imports WHERE workspace_id = ? AND addon_id = ?${statuses ? ` AND status IN (${marks(statuses)})` : ""} ORDER BY created_at DESC, import_id DESC LIMIT ?`,
      [
        installation.workspaceId,
        installation.addonId,
        ...(statuses ?? []),
        limit,
      ],
    ),
  );
  return rows.map((row) => {
    const message = sqlOptionalText(row.message, "message");
    return {
      importId: sqlText(row.import_id, "import_id"),
      createdAt: sqlInt(row.created_at, "created_at"),
      status: sqlText(row.status, "status") as S,
      ...(message !== undefined && { message }),
    };
  });
}

/** Change the status of an import if it still has one of the expected statuses. */
export async function moveImport(
  db: SqlDatabase,
  ref: ImportRef,
  from: readonly ImportStatus[],
  to: ImportStatus,
  message: string | null = null,
): Promise<boolean> {
  const moved = await db.run(
    sql(
      `UPDATE csv_imports SET status = ?, message = ? WHERE ${OF_IMPORT} AND status IN (${marks(from)}) RETURNING import_id`,
      [to, message, ...ids(ref), ...from],
    ),
  );
  return moved.length > 0;
}

export async function importStatus(
  db: SqlDatabase,
  ref: ImportRef,
): Promise<ImportStatus | undefined> {
  const row = await firstRow(
    db,
    sql(`SELECT status FROM csv_imports WHERE ${OF_IMPORT}`, ids(ref)),
  );
  return row && (sqlText(row.status, "status") as ImportStatus);
}

/** Rows with this outcome, in file order. */
export async function rowsWith(
  db: SqlDatabase,
  ref: ImportRef,
  outcome: "pending" | "uncertain",
  limit: number,
): Promise<WriteRow[]> {
  const rows = await db.run(
    sql(
      `SELECT row_number, attempt, entry FROM csv_import_rows WHERE ${OF_IMPORT} AND outcome = ? ORDER BY row_number LIMIT ?`,
      [...ids(ref), outcome, limit],
    ),
  );
  return rows.map((row) => ({
    rowNumber: sqlInt(row.row_number, "row_number"),
    attempt: sqlInt(row.attempt, "attempt"),
    entry: JSON.parse(sqlText(row.entry, "entry")) as Entry,
  }));
}

/** The first rows of an import, in file order. */
export async function shownRows(
  db: SqlDatabase,
  ref: ImportRef,
  limit: number,
): Promise<ShownRow[]> {
  const rows = await db.run(
    sql(
      `SELECT row_number, outcome, mapping, problem FROM csv_import_rows WHERE ${OF_IMPORT} ORDER BY row_number LIMIT ?`,
      [...ids(ref), limit],
    ),
  );
  return rows.map((row) => {
    const mapping = sqlOptionalText(row.mapping, "mapping");
    const problem = sqlOptionalText(row.problem, "problem");
    return {
      rowNumber: sqlInt(row.row_number, "row_number"),
      outcome: sqlText(row.outcome, "outcome") as Outcome,
      ...(mapping !== undefined && { mapping: JSON.parse(mapping) as Mapping }),
      ...(problem !== undefined && { problem }),
    };
  });
}

/** Record the outcome of the attempt that the job made. A row that another run moved on stays as it is. */
export async function recordRow(
  db: SqlDatabase,
  ref: ImportRef,
  row: WriteRow,
  outcome: Outcome,
  change: {
    readonly attempt?: number;
    readonly entryId?: string;
    readonly problem?: string;
  } = {},
): Promise<void> {
  await db.run(
    sql(
      `UPDATE csv_import_rows SET outcome = ?, attempt = ?, entry_id = ?, problem = ? WHERE ${OF_IMPORT} AND row_number = ? AND attempt = ? AND outcome IN ('pending', 'uncertain')`,
      [
        outcome,
        change.attempt ?? row.attempt,
        change.entryId ?? null,
        change.problem ?? null,
        ...ids(ref),
        row.rowNumber,
        row.attempt,
      ],
    ),
  );
}

/** The number of rows of each outcome. */
export async function counts(
  db: SqlDatabase,
  ref: ImportRef,
): Promise<Record<Outcome, number>> {
  const rows = await db.run(
    sql(
      `SELECT outcome, COUNT(*) AS n FROM csv_import_rows WHERE ${OF_IMPORT} GROUP BY outcome`,
      ids(ref),
    ),
  );
  const result: Record<Outcome, number> = {
    invalid: 0,
    exists: 0,
    pending: 0,
    created: 0,
    rejected: 0,
    uncertain: 0,
  };
  for (const row of rows)
    result[sqlText(row.outcome, "outcome") as Outcome] = sqlInt(row.n, "n");
  return result;
}
