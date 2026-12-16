import { firstRow, integer } from "./database";
import { sql, sqlText, type SqlRow } from "../stores/sql";
import type { JobLeases } from "./leases";
import { finishRun, interruption } from "./receipts";
import type { JobStateTableSpec, Kind } from "./states";
import { readSubject, subjectFrom, type Storage } from "./subjects";

type RepairStore<T extends JobStateTableSpec> = Storage<T> & JobLeases;
const REPAIR_PAGE_SIZE = 128;
const stale = `r.subject_id = s.id AND r.owner = s.running_owner AND r.status = 'running'
  AND NOT EXISTS (SELECT 1 FROM clockify_job_leases l WHERE l.subject_id = s.id AND l.expires_at >= ?)`;
const candidate = "s.*, r.id AS receipt_id, r.kind AS running_kind";

async function repair<T extends JobStateTableSpec>(
  store: RepairStore<T>,
  row: SqlRow,
  source: "start" | "read",
): Promise<boolean> {
  const kind = sqlText(row.running_kind, "running_kind") as Kind<T>;
  if (!Object.hasOwn(store.states.kinds, kind)) return false;
  const rule = store.states.kinds[kind];
  if (source === "read" && rule.busyStaleRepair === false) return false;
  const subject = subjectFrom(row, store.states);
  if (subject.status !== "running" || subject.state !== rule.running) return false;
  const owner = crypto.randomUUID();
  if (!(await store.leaseAcquire(subject.id, owner)).ok) return false;
  try {
    const run = {
      subject,
      kind,
      owner: subject.runningOwner,
      receiptId: sqlText(row.receipt_id, "receipt_id"),
    };
    return await finishRun(store, run, interruption(store), owner);
  } finally {
    await store.leaseRelease(subject.id, owner);
  }
}

export async function loadSubject<T extends JobStateTableSpec>(
  store: RepairStore<T>,
  id: string,
  source: "start" | "read",
) {
  const row = await firstRow(
    store.db,
    sql(
      `SELECT ${candidate} FROM clockify_job_subjects s
     LEFT JOIN clockify_job_receipts r ON ${stale} WHERE s.id = ?`,
      [store.now(), id],
    ),
  );
  if (!row) return undefined;
  if (row.receipt_id === null) return subjectFrom(row, store.states);
  await repair(store, row, source);
  return readSubject(store, id);
}

export async function repairInterrupted<T extends JobStateTableSpec>(store: RepairStore<T>) {
  const [count] = await store.db.run(
    sql("SELECT count(*) AS total FROM clockify_job_receipts WHERE status = 'running'"),
  );
  const maxPages = Math.ceil(integer(count, "total") / REPAIR_PAGE_SIZE);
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
      if (await repair(store, row, "start")) repaired++;
    }
    if (rows.length < REPAIR_PAGE_SIZE) break;
  }
  return repaired;
}
