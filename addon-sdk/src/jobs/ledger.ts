import { firstRow, integer } from "./database";
import { assertNever } from "../shared/assert-never";
import { sql, sqlText, type SqlDatabase, type SqlRow } from "../stores/sql";
import { JobFenceError, type JobFence } from "./fence";
import { rowResult, type ProcessRow, type RowResult } from "./outcomes";
import { leaseGuard } from "./leases";
import type { JobRun } from "./receipts";
import type { JobStateTableSpec } from "./states";
import { type Storage } from "./subjects";

interface RowIdentity {
  readonly subjectId: string;
  readonly rowKey: string;
  readonly marker: string;
  readonly owner: string | null;
  readonly updatedAt: number;
}

export type JobRow = RowIdentity &
  (RowResult | { readonly status: "pending"; readonly attempt: "unsent" | "sent" });
export type ProcessedRow = RowIdentity & RowResult;

function rowFrom(row: SqlRow): JobRow {
  const base = {
    subjectId: sqlText(row.subject_id, "subject_id"),
    rowKey: sqlText(row.row_key, "row_key"),
    marker: sqlText(row.marker, "marker"),
    owner: row.owner === null ? null : sqlText(row.owner, "owner"),
    updatedAt: integer(row, "updated_at"),
  };
  const status = sqlText(row.status, "status") as JobRow["status"];
  switch (status) {
    case "pending":
      if (row.attempt !== "sent" && row.attempt !== "unsent")
        throw new Error("Missing job row attempt.");
      return { ...base, status, attempt: row.attempt };
    case "created":
      return { ...base, status, targetId: sqlText(row.target_id, "target_id") };
    case "refused":
    case "possibly-committed":
      return { ...base, status, reason: sqlText(row.reason, "reason") };
    default:
      return assertNever(status);
  }
}

export async function readRow(
  db: SqlDatabase,
  subjectId: string,
  rowKey: string,
): Promise<JobRow | undefined> {
  const row = await firstRow(
    db,
    sql("SELECT * FROM clockify_job_rows WHERE subject_id = ? AND row_key = ?", [
      subjectId,
      rowKey,
    ]),
  );
  return row && rowFrom(row);
}

const unsent = "clockify_job_rows.status = 'pending' AND clockify_job_rows.attempt = 'unsent'";

export function rowProcessor<T extends JobStateTableSpec>(
  { db, now }: Storage<T>,
  { subject, owner }: JobRun<T>,
  fence: JobFence,
) {
  const id = subject.id;
  async function claim(rowKey: string, marker: string) {
    await fence();
    const time = now();
    const lease = leaseGuard(db, id, owner, time);
    const row = await firstRow(
      db,
      sql(
        `INSERT INTO clockify_job_rows
        (subject_id,row_key,workspace_id,addon_id,marker,status,attempt,owner,updated_at)
       SELECT id, ?, workspace_id, addon_id, ?, 'pending', 'unsent', running_owner, ?
         FROM clockify_job_subjects WHERE id = ? AND running_owner = ? AND state = ? AND ${lease.sql}
       ON CONFLICT (subject_id,row_key) DO UPDATE SET
         owner = EXCLUDED.owner, updated_at = EXCLUDED.updated_at,
         marker = CASE WHEN ${unsent} THEN EXCLUDED.marker ELSE clockify_job_rows.marker END,
         status = CASE WHEN ${unsent} THEN 'pending' ELSE 'possibly-committed' END,
         attempt = CASE WHEN ${unsent} THEN 'unsent' ELSE NULL END,
         reason = CASE WHEN ${unsent} THEN NULL ELSE COALESCE(clockify_job_rows.reason,'sent') END
       WHERE clockify_job_rows.status IN ('pending','possibly-committed')
       RETURNING *`,
        [rowKey, marker, time, id, owner, subject.state, ...lease.params],
      ),
    );
    const result = row ? rowFrom(row) : await readRow(db, id, rowKey);
    await fence();
    if (!result || (!row && result.status !== "created" && result.status !== "refused"))
      throw new JobFenceError("lost-lease");
    return result;
  }

  async function update(row: JobRow, outcome: RowResult | { status: "pending"; attempt: "sent" }) {
    const time = now();
    const lease = leaseGuard(db, id, owner, time);
    const saved = await firstRow(
      db,
      sql(
        `UPDATE clockify_job_rows SET status = ?, attempt = ?, target_id = ?, reason = ?, updated_at = ?
       WHERE subject_id = ? AND row_key = ? AND owner = ? AND marker = ? AND status = ?
         AND ${row.status === "pending" ? "attempt = ?" : "attempt IS NULL"}
         AND ${lease.sql} AND EXISTS (SELECT 1 FROM clockify_job_subjects
           WHERE id = ? AND running_owner = ? AND state = ?) RETURNING *`,
        [
          outcome.status,
          "attempt" in outcome ? outcome.attempt : null,
          "targetId" in outcome ? outcome.targetId : null,
          "reason" in outcome ? outcome.reason : null,
          time,
          id,
          row.rowKey,
          owner,
          row.marker,
          row.status,
          ...(row.status === "pending" ? [row.attempt] : []),
          ...lease.params,
          id,
          owner,
          subject.state,
        ],
      ),
    );
    if (!saved) {
      await fence();
      throw new JobFenceError("lost-lease");
    }
    return rowFrom(saved);
  }

  async function check<V>(
    action: NonNullable<ProcessRow<V>["readBack"]>,
    marker: string,
    extractId: ProcessRow<V>["extractId"],
  ): Promise<RowResult> {
    await fence();
    try {
      return rowResult(await action(marker), extractId);
    } catch (error) {
      if (error instanceof JobFenceError) throw error;
      return { status: "possibly-committed", reason: "unreadable" };
    }
  }

  async function process<V>(input: ProcessRow<V>): Promise<ProcessedRow> {
    let row = await claim(input.rowKey, input.marker);
    if (row.status === "pending") {
      row = await update(row, { status: "pending", attempt: "sent" });
      const outcome = await check(input.send, row.marker, input.extractId);
      row = await update(row, outcome);
    }
    if (row.status === "possibly-committed" && input.readBack) {
      const found = await check(input.readBack, row.marker, input.extractId);
      row = await update(row, found);
    }
    if (row.status === "pending") throw new Error("The job row has no outcome.");
    return row;
  }

  const active = new Map<string, Promise<ProcessedRow>>();
  return function processRow<V>(input: ProcessRow<V>): Promise<ProcessedRow> {
    const { rowKey } = input;
    const pending = active.get(rowKey);
    if (pending) return pending;
    const result = process({ ...input }).finally(() => active.delete(rowKey));
    active.set(rowKey, result);
    return result;
  };
}
