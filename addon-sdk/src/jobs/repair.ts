import { brandClass } from "../shared/brand";
import { firstRow, sqlInt, sql, sqlText, type SqlRow } from "../stores/sql";
import type { JobLeases } from "./leases";
import { finishRun, interruption } from "./receipts";
import type { JobStateTableSpec, Kind } from "./states";
import {
  readSubject,
  subjectFrom,
  type JobSubject,
  type RepairingJobSubject,
  type Storage,
} from "./subjects";

/** A replacement holds the lease while the prior run is still recorded. Retry the read. */
export class JobRepairPendingError extends Error {
  static {
    brandClass(this, "JobRepairPendingError");
  }

  override readonly name = "JobRepairPendingError";
  constructor() {
    super("Job recovery is in progress. Retry the read.");
  }
}

type RepairStore<T extends JobStateTableSpec> = Storage<T> & JobLeases;
const REPAIR_PAGE_SIZE = 128;
const stale = `r.subject_id = s.id AND r.generation = s.generation AND r.status = 'running'
  AND NOT EXISTS (SELECT 1 FROM clockify_job_leases l WHERE l.subject_id = s.id AND l.generation = s.generation AND l.owner = r.owner AND l.confirmed_until > ?)`;
const candidate = "s.*, r.id AS receipt_id, r.kind AS running_kind, r.owner AS receipt_owner";

async function repair<T extends JobStateTableSpec>(
  store: RepairStore<T>,
  row: SqlRow,
): Promise<boolean> {
  const kind = sqlText(row.running_kind, "running_kind") as Kind<T>;
  if (!Object.hasOwn(store.states.kinds, kind)) return false;
  const rule = store.states.kinds[kind];
  const subject = subjectFrom(row, store.states);
  const receiptId = sqlText(row.receipt_id, "receipt_id");
  const previous = sqlText(row.receipt_owner, "receipt_owner");
  if (subject.status !== "running" || subject.runningOwner !== previous) {
    const time = store.now();
    const rows = await store.db.run(
      sql(
        `UPDATE clockify_job_receipts SET status = 'interrupted', error = ?, finished_at = ?
       WHERE id = ? AND subject_id = ? AND generation = ? AND owner = ? AND status = 'running'
       AND EXISTS (SELECT 1 FROM clockify_job_subjects WHERE id = ? AND generation = ? AND revision = ?
         AND (running_owner IS NULL OR running_owner <> ?))
       AND NOT EXISTS (SELECT 1 FROM clockify_job_leases WHERE subject_id = ? AND generation = ? AND owner = ? AND confirmed_until > ?)
       RETURNING id`,
        [
          store.interruptedJobMessage,
          time,
          receiptId,
          subject.id,
          subject.generation,
          previous,
          subject.id,
          subject.generation,
          subject.revision,
          previous,
          subject.id,
          subject.generation,
          previous,
          time,
        ],
      ),
    );
    return rows.length > 0;
  }
  if (subject.state !== rule.running || (await store.leaseHolder(subject)) !== undefined)
    return false;
  const owner = crypto.randomUUID();
  if (!(await store.leaseAcquire(subject, owner)).ok) return false;
  try {
    const run = {
      subject,
      kind,
      owner: subject.runningOwner,
      receiptId,
    };
    return await finishRun(store, run, interruption(store), { holder: owner });
  } finally {
    await store.leaseRelease(subject, owner);
  }
}

export async function loadSubject<T extends JobStateTableSpec>(
  store: RepairStore<T>,
  id: string,
  generation?: string,
  receiptId?: string,
) {
  const subject = await recoverSubject(store, id, generation, receiptId);
  if (subject?.status === "repairing") throw new JobRepairPendingError();
  return subject;
}

export async function recoverSubject<T extends JobStateTableSpec>(
  store: RepairStore<T>,
  id: string,
  generation?: string,
  receiptId?: string,
): Promise<JobSubject<T> | RepairingJobSubject<T> | undefined> {
  const row = await firstRow(
    store.db,
    sql(
      `SELECT ${candidate} FROM clockify_job_subjects s
     LEFT JOIN clockify_job_receipts r ON ${stale}${receiptId === undefined ? " AND r.owner = s.running_owner" : " AND r.id = ?"}
     WHERE s.id = ?${generation === undefined ? "" : " AND s.generation = ?"}`,
      [
        store.now(),
        ...(receiptId === undefined ? [] : [receiptId]),
        id,
        ...(generation === undefined ? [] : [generation]),
      ],
    ),
  );
  if (!row) return undefined;
  if (row.receipt_id === null) return subjectFrom(row, store.states);
  const repaired = await repair(store, row);
  const current = await readSubject(store, id, sqlText(row.generation, "generation"));
  if (
    !repaired &&
    current?.status === "running" &&
    current.runningOwner === row.receipt_owner &&
    (await store.leaseHolder(current)) !== current.runningOwner
  ) {
    const { runningOwner: _owner, ...committed } = current;
    return { ...committed, status: "repairing" };
  }
  return current;
}

/** Repair the stale runs that hold open slots of one installation. True when a run was repaired. */
export async function repairOpenSlots<T extends JobStateTableSpec>(
  store: RepairStore<T>,
  workspaceId: string,
  addonId: string,
): Promise<boolean> {
  const rows = await store.db.run(
    sql(
      `SELECT ${candidate} FROM clockify_job_subjects s
     JOIN clockify_job_receipts r ON ${stale} AND r.owner = s.running_owner
     WHERE s.workspace_id = ? AND s.addon_id = ? AND s.open_key IS NOT NULL LIMIT ?`,
      [store.now(), workspaceId, addonId, REPAIR_PAGE_SIZE],
    ),
  );
  let repaired = false;
  for (const row of rows) if (await repair(store, row)) repaired = true;
  return repaired;
}

export async function repairInterrupted<T extends JobStateTableSpec>(store: RepairStore<T>) {
  const [count] = await store.db.run(
    sql("SELECT count(*) AS total FROM clockify_job_receipts WHERE status = 'running'"),
  );
  const maxPages = Math.ceil(sqlInt(count.total, "total") / REPAIR_PAGE_SIZE);
  let repaired = 0;
  let cursor = "";
  const time = store.now();
  for (let page = 0; page < maxPages; page++) {
    const rows = await store.db.run(
      sql(
        `SELECT ${candidate} FROM clockify_job_subjects s JOIN clockify_job_receipts r ON ${stale}
       WHERE r.id > ? ORDER BY r.id LIMIT ?`,
        [time, cursor, REPAIR_PAGE_SIZE],
      ),
    );
    for (const row of rows) {
      cursor = sqlText(row.receipt_id, "receipt_id");
      if (await repair(store, row)) repaired++;
    }
    if (rows.length < REPAIR_PAGE_SIZE) break;
  }
  return repaired;
}
