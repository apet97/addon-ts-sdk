import { addon } from "../generated/behavior-policy";
import { assertNever } from "../shared/assert-never";
import { firstRow, sqlInt, sql, sqlText, type SqlDatabase, type SqlRow } from "../stores/sql";
import { JobFenceError, jobFenceErrorOf, type JobFence } from "./fence";
import { rowResult, type ProcessRow, type RowResult } from "./outcomes";
import { bounded, MAX_TIMER_MS } from "./options";
import { leaseGuard } from "./leases";
import type { JobRun } from "./receipts";
import type { JobStateTableSpec } from "./states";
import { type Storage } from "./subjects";

interface RowIdentity {
  readonly subjectId: string;
  readonly generation: string;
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
    generation: sqlText(row.generation, "generation"),
    rowKey: sqlText(row.row_key, "row_key"),
    marker: sqlText(row.marker, "marker"),
    owner: row.owner === null ? null : sqlText(row.owner, "owner"),
    updatedAt: sqlInt(row.updated_at, "updated_at"),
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
  generation?: string,
): Promise<JobRow | undefined> {
  const row = await firstRow(
    db,
    sql(
      `SELECT * FROM clockify_job_rows WHERE subject_id = ? AND row_key = ?${generation === undefined ? "" : " AND generation = ?"}`,
      [subjectId, rowKey, ...(generation === undefined ? [] : [generation])],
    ),
  );
  return row && rowFrom(row);
}

/**
 * How many rows that have ended one run remembers, the latest ones. Each older one costs its own queries again, so a
 * Worker gets through a list of about this length.
 */
const ENDED_ROWS = 5_000;

const unsent = "clockify_job_rows.status = 'pending' AND clockify_job_rows.attempt = 'unsent'";

/** When the send of an attempted row must have left (its sender's lease end), or undefined if unknown. */
function sendByOf(row: SqlRow | undefined): number | undefined {
  return row?.send_by === null || row?.send_by === undefined
    ? undefined
    : sqlInt(row.send_by, "send_by");
}

export function rowProcessor<T extends JobStateTableSpec>(
  { db, now }: Storage<T>,
  { subject, owner }: JobRun<T>,
  fence: JobFence,
  limit: number,
  maxQueued: number,
  /** Learns that a row was sent or ended, so that the next run does not send it again. */
  advanced: () => void,
) {
  const id = subject.id;
  /**
   * The rows of this subject that have ended, by their keys. A run that goes on where another one stopped asks for all
   * of them again, and D1 counts its queries. So the first such row reads them all with one query.
   */
  let ended: Promise<Map<string, ProcessedRow>> | undefined;
  async function readEnded() {
    try {
      const rows = await db.run(
        sql(
          `SELECT * FROM clockify_job_rows WHERE subject_id = ? AND generation = ? AND status IN ('created','refused')
           ORDER BY updated_at DESC LIMIT ?`,
          [id, subject.generation, ENDED_ROWS],
        ),
      );
      return new Map(rows.map(rowFrom).map((row) => [row.rowKey, row as ProcessedRow]));
    } catch (error) {
      // The next row tries again.
      ended = undefined;
      throw error;
    }
  }

  async function claim(rowKey: string, marker: string) {
    await fence();
    const time = now();
    const lease = leaseGuard(db, subject, owner, time);
    const row = await firstRow(
      db,
      sql(
        `INSERT INTO clockify_job_rows
        (subject_id,generation,row_key,workspace_id,addon_id,marker,status,attempt,owner,updated_at)
       SELECT id, generation, ?, workspace_id, addon_id, ?, 'pending', 'unsent', running_owner, ?
         FROM clockify_job_subjects WHERE id = ? AND generation = ? AND running_owner = ? AND state = ? AND ${lease.sql}
       ON CONFLICT (subject_id,row_key) DO UPDATE SET
         owner = EXCLUDED.owner, updated_at = CASE WHEN ${unsent} THEN EXCLUDED.updated_at ELSE clockify_job_rows.updated_at END,
         marker = CASE WHEN ${unsent} THEN EXCLUDED.marker ELSE clockify_job_rows.marker END,
         status = CASE WHEN ${unsent} THEN 'pending' ELSE 'possibly-committed' END,
         attempt = CASE WHEN ${unsent} THEN 'unsent' ELSE NULL END,
         reason = CASE WHEN ${unsent} THEN NULL ELSE COALESCE(clockify_job_rows.reason,'sent') END
       WHERE clockify_job_rows.generation = EXCLUDED.generation AND clockify_job_rows.status IN ('pending','possibly-committed')
       RETURNING *`,
        [rowKey, marker, time, id, subject.generation, owner, subject.state, ...lease.params],
      ),
    );
    const result = row ? rowFrom(row) : await readRow(db, id, rowKey, subject.generation);
    await fence();
    if (!result || (!row && result.status !== "created" && result.status !== "refused"))
      throw new JobFenceError("lost-lease");
    if (!row) await (ended ??= readEnded());
    return { row: result, sendBy: sendByOf(row) };
  }

  /**
   * Check ownership and mark the row sent in one statement, recording this run's lease end as the time
   * by which the send must leave. The send follows with no other step in between, so a worker that
   * lost the job cannot send: either this statement saw its lease, or it changed nothing.
   */
  async function claimSend(row: JobRow) {
    const time = now();
    const lease = leaseGuard(db, subject, owner, time);
    const saved = await firstRow(
      db,
      sql(
        `UPDATE clockify_job_rows SET attempt = 'sent', updated_at = ?,
           send_by = (SELECT confirmed_until FROM clockify_job_leases WHERE subject_id = ? AND generation = ? AND owner = ?)
         WHERE subject_id = ? AND generation = ? AND row_key = ? AND owner = ? AND marker = ?
           AND status = 'pending' AND attempt = 'unsent' AND ${lease.sql}
           AND EXISTS (SELECT 1 FROM clockify_job_subjects
             WHERE id = ? AND generation = ? AND running_owner = ? AND state = ?)
           AND EXISTS (SELECT 1 FROM clockify_installations i WHERE i.workspace_id = clockify_job_rows.workspace_id
             AND i.addon_id = clockify_job_rows.addon_id AND i.status = 'ACTIVE')
         RETURNING *`,
        [
          time,
          id,
          subject.generation,
          owner,
          id,
          subject.generation,
          row.rowKey,
          owner,
          row.marker,
          ...lease.params,
          id,
          subject.generation,
          owner,
          subject.state,
        ],
      ),
    );
    if (!saved) {
      await fence();
      throw new JobFenceError("lost-lease");
    }
    return { row: rowFrom(saved), sendBy: sendByOf(saved)! };
  }

  async function update(row: JobRow, outcome: RowResult | { status: "pending"; attempt: "sent" }) {
    const time = now();
    const lease = leaseGuard(db, subject, owner, time);
    const saved = await firstRow(
      db,
      sql(
        `UPDATE clockify_job_rows SET status = ?, attempt = ?, target_id = ?, reason = ?, updated_at = ?
       WHERE subject_id = ? AND generation = ? AND row_key = ? AND owner = ? AND marker = ? AND status = ?
         AND ${row.status === "pending" ? "attempt = ?" : "attempt IS NULL"}
         AND ${lease.sql} AND EXISTS (SELECT 1 FROM clockify_job_subjects
           WHERE id = ? AND generation = ? AND running_owner = ? AND state = ?) RETURNING *`,
        [
          outcome.status,
          "attempt" in outcome ? outcome.attempt : null,
          "targetId" in outcome ? outcome.targetId : null,
          "reason" in outcome ? outcome.reason : null,
          row.status === "possibly-committed" && outcome.status === "possibly-committed"
            ? row.updatedAt
            : time,
          id,
          subject.generation,
          row.rowKey,
          owner,
          row.marker,
          row.status,
          ...(row.status === "pending" ? [row.attempt] : []),
          ...lease.params,
          id,
          subject.generation,
          owner,
          subject.state,
        ],
      ),
    );
    if (!saved) {
      await fence();
      throw new JobFenceError("lost-lease");
    }
    const next = rowFrom(saved);
    if (next.status !== row.status) advanced();
    return next;
  }

  /**
   * Take the claim of a send back: the job's fence stopped the request before it left. That is a fact and not a new
   * decision, so it needs no lease. The row stays as it is when another worker took it over meanwhile.
   */
  async function unclaimSend(row: JobRow) {
    await db.run(
      sql(
        `UPDATE clockify_job_rows SET attempt = 'unsent', send_by = NULL, updated_at = ?
         WHERE subject_id = ? AND generation = ? AND row_key = ? AND owner = ? AND marker = ?
           AND status = 'pending' AND attempt = 'sent'`,
        [now(), id, subject.generation, row.rowKey, owner, row.marker],
      ),
    );
  }

  async function check<V>(
    action: () => ReturnType<NonNullable<ProcessRow<V>["readBack"]>>,
    extractId: ProcessRow<V>["extractId"],
    fenced = true,
  ): Promise<RowResult> {
    if (fenced) await fence();
    try {
      const answer = await action();
      const stopped = answer.status === "refused" && jobFenceErrorOf(answer.error);
      if (stopped) throw stopped;
      return rowResult(answer, extractId);
    } catch (error) {
      const fenced = jobFenceErrorOf(error);
      if (fenced) throw fenced;
      return { status: "possibly-committed", reason: "unreadable" };
    }
  }

  async function process<V>(input: ProcessRow<V>): Promise<ProcessedRow> {
    const settle = bounded(
      input.settlementMs ?? addon.settlementMs,
      "settlementMs",
      0,
      MAX_TIMER_MS,
    );
    const known = (await ended)?.get(input.rowKey);
    if (known) return known;
    const claimedRow = await claim(input.rowKey, input.marker);
    const { sendBy } = claimedRow;
    let { row } = claimedRow;
    if (row.status === "pending") {
      const claimed = await claimSend(row);
      row = claimed.row;
      const left = claimed.sendBy - now();
      let outcome: RowResult = { status: "possibly-committed", reason: "lease-ended" };
      if (left > 0)
        try {
          outcome = await check(
            () =>
              input.send(row.marker, {
                signal: AbortSignal.timeout(Math.min(Math.ceil(left), MAX_TIMER_MS)),
              }),
            input.extractId,
            false,
          );
        } catch (error) {
          // Without an answer of the database the row stays sent, and a later run looks for it in Clockify.
          if (jobFenceErrorOf(error)?.notSent) await unclaimSend(row).catch(() => undefined);
          throw error;
        }
      row = await update(row, outcome);
    }
    const { readBack } = input;
    // A row whose sender never recorded an answer (reason "sent", set by a takeover's claim) may
    // still have that send in flight until the sender's lease end plus the attempt deadline.
    const othersSettled =
      row.status !== "possibly-committed" ||
      row.reason !== "sent" ||
      sendBy === undefined ||
      now() >= sendBy + addon.deadline;
    if (
      row.status === "possibly-committed" &&
      readBack &&
      othersSettled &&
      now() - row.updatedAt >= settle
    ) {
      const previous = row;
      const found = await check(() => readBack(previous.marker, { ...previous }), input.extractId);
      row = await update(row, found);
    }
    if (row.status === "pending") throw new Error("The job row has no outcome.");
    return row;
  }

  const queue: (() => void)[] = [];
  // shift() is undefined on an empty queue; the array type does not say so.
  const nextQueued = (): (() => void) | undefined => queue.shift();
  let running = 0;
  async function schedule<V>(input: ProcessRow<V>) {
    if (running === limit) {
      await new Promise<void>((resolve) => queue.push(resolve));
    } else running++;
    try {
      return await process(input);
    } finally {
      const next = nextQueued();
      if (next) next();
      else running--;
    }
  }

  const active = new Map<string, Promise<ProcessedRow>>();
  function processRow<V>(input: ProcessRow<V>): Promise<ProcessedRow> {
    const { rowKey } = input;
    const pending = active.get(rowKey);
    if (pending) return pending;
    if (running === limit && queue.length >= maxQueued)
      return Promise.reject(new RangeError("The job row queue is full."));
    const result = schedule({ ...input }).finally(() => active.delete(rowKey));
    active.set(rowKey, result);
    return result;
  }

  /** Reopen a settled row so the next processRow sends it once more. A row that may have been sent stays. */
  async function releaseRow(rowKey: string): Promise<boolean> {
    if (active.has(rowKey)) return false;
    await fence();
    const time = now();
    const lease = leaseGuard(db, subject, owner, time);
    const released = await firstRow(
      db,
      sql(
        `UPDATE clockify_job_rows SET status = 'pending', attempt = 'unsent', target_id = NULL, reason = NULL,
           send_by = NULL, owner = ?, updated_at = ?
         WHERE subject_id = ? AND generation = ? AND row_key = ? AND status IN ('created','refused')
           AND ${lease.sql} AND EXISTS (SELECT 1 FROM clockify_job_subjects
             WHERE id = ? AND generation = ? AND running_owner = ? AND state = ?) RETURNING row_key`,
        [
          owner,
          time,
          id,
          subject.generation,
          rowKey,
          ...lease.params,
          id,
          subject.generation,
          owner,
          subject.state,
        ],
      ),
    );
    await fence();
    (await ended)?.delete(rowKey);
    return Boolean(released);
  }

  return { processRow, releaseRow };
}

/** Rows of one subject generation in row key order, after `after`. */
export async function listRows(
  db: SqlDatabase,
  subjectId: string,
  generation: string,
  { after, limit }: { readonly after?: string; readonly limit: number },
): Promise<JobRow[]> {
  const rows = await db.run(
    sql(
      `SELECT * FROM clockify_job_rows WHERE subject_id = ? AND generation = ?${after === undefined ? "" : " AND row_key > ?"}
       ORDER BY row_key LIMIT ?`,
      [subjectId, generation, ...(after === undefined ? [] : [after]), limit],
    ),
  );
  return rows.map(rowFrom);
}
