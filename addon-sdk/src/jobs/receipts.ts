import { acquireLease, leaseExpiry, leaseGuard } from "./leases";
import { assertNever } from "../shared/assert-never";
import { firstRow, sqlInt, sql, sqlText, type SqlDatabase } from "../stores/sql";
import type { JobStateTableSpec, Kind } from "./states";
import {
  changeSubject,
  readSubject,
  subjectFrom,
  subjectInsert,
  type NewSubject,
  type JobSubject,
  type Storage,
} from "./subjects";

export type Outcome<R, Details = unknown> =
  | { readonly status: "succeeded"; readonly result: R }
  | { readonly status: "failed"; readonly error: string }
  | ({ readonly status: "interrupted"; readonly error: string } & Details);

/** A receipt stays this long after its run started. The next start of its subject deletes the older ones. */
export const JOB_RECEIPT_DAYS = 7;
/** The most receipts that one start deletes. A start stays short while it works through a long history. */
export const MAX_RECEIPTS_PER_CLEANUP = 500;

export type JobReceipt = {
  readonly id: string;
  readonly subjectId: string;
  readonly generation: string;
  readonly kind: string;
  readonly owner: string;
  readonly startedAt: number;
} & ({ readonly status: "running" } | ({ readonly finishedAt: number } & Outcome<unknown>));

export async function readReceipt(db: SqlDatabase, id: string): Promise<JobReceipt | undefined> {
  const row = await firstRow(db, sql("SELECT * FROM clockify_job_receipts WHERE id = ?", [id]));
  if (!row) return undefined;
  const base = {
    id,
    subjectId: sqlText(row.subject_id, "subject_id"),
    generation: sqlText(row.generation, "generation"),
    kind: sqlText(row.kind, "kind"),
    owner: sqlText(row.owner, "owner"),
    startedAt: sqlInt(row.started_at, "started_at"),
  };
  const status = sqlText(row.status, "status") as JobReceipt["status"];
  switch (status) {
    case "running":
      return { ...base, status };
    case "succeeded":
      return {
        ...base,
        status,
        finishedAt: sqlInt(row.finished_at, "finished_at"),
        result: JSON.parse(sqlText(row.result_json, "result_json")),
      };
    case "failed":
    case "interrupted":
      return {
        ...base,
        status,
        finishedAt: sqlInt(row.finished_at, "finished_at"),
        error: sqlText(row.error, "error"),
      };
    default:
      return assertNever(status);
  }
}

/** What the schedule knows of a job that has run. */
export interface LastRun {
  readonly revision: number;
  /** A process runs the job, or it ended in the middle of the run. */
  readonly open: boolean;
  /**
   * From when the next period counts: the time of the check that started the last run, or the start of a run that
   * something else than the schedule started. A run starts some time after its check, and not always the same time.
   */
  readonly countedFrom: number | undefined;
}

/** The last run of each of these subjects that has one, up to 100 subjects in one query. */
export async function lastRuns(
  db: SqlDatabase,
  subjectIds: readonly string[],
): Promise<ReadonlyMap<string, LastRun>> {
  const rows = await db.run(
    sql(
      `SELECT s.id, s.revision, s.running_owner,
         (SELECT COALESCE(r.scheduled_at, r.started_at) FROM clockify_job_receipts r
          WHERE r.subject_id = s.id ORDER BY r.started_at DESC LIMIT 1) AS counted_from
       FROM clockify_job_subjects s WHERE s.id IN (${subjectIds.map(() => "?").join(", ")})`,
      subjectIds,
    ),
  );
  return new Map(
    rows.map((row) => [
      sqlText(row.id, "id"),
      {
        revision: sqlInt(row.revision, "revision"),
        open: row.running_owner !== null,
        countedFrom:
          row.counted_from === null ? undefined : sqlInt(row.counted_from, "counted_from"),
      },
    ]),
  );
}

export interface JobRun<T extends JobStateTableSpec> {
  readonly subject: JobSubject<T>;
  readonly kind: Kind<T>;
  readonly owner: string;
  readonly receiptId: string;
}

export async function beginRun<T extends JobStateTableSpec>(
  { db, states, now }: Storage<T>,
  subject: JobSubject<T> | (NewSubject<T> & { id: string; generation: string; leaseMs: number }),
  kind: Kind<T>,
  owner: string,
  scheduledAt?: number,
): Promise<JobRun<T> | undefined> {
  const time = now();
  const receiptId = crypto.randomUUID();
  const running = states.kinds[kind].running;
  const lease = leaseGuard(db, subject, owner, time);
  const guard = sql(
    `${lease.sql}
    AND EXISTS (SELECT 1 FROM clockify_installations WHERE workspace_id = ? AND addon_id = ? AND status = 'ACTIVE')`,
    [...lease.params, subject.workspaceId, subject.addonId],
  );
  const existing = "revision" in subject;
  const changes = existing
    ? [changeSubject(states, subject, running, owner, time, guard, { kind })]
    : [
        subjectInsert(states, subject, time, owner),
        acquireLease(subject, owner, time, leaseExpiry(time, subject.leaseMs)),
      ];
  const results = await db.atomic([
    ...changes,
    sql(
      `INSERT INTO clockify_job_receipts
      (id, subject_id, generation, workspace_id, addon_id, kind, owner, status, started_at, scheduled_at)
      SELECT ?, id, generation, workspace_id, addon_id, kind, running_owner, 'running', ?, ? FROM clockify_job_subjects
      WHERE id = ? AND generation = ? AND running_owner = ? AND state = ? AND revision = ?
        AND ${lease.sql} RETURNING id`,
      [
        receiptId,
        time,
        // A check that names a time to come would hold the next runs back.
        scheduledAt === undefined ? null : Math.min(scheduledAt, time),
        subject.id,
        subject.generation,
        owner,
        running,
        existing ? subject.revision + 1 : 1,
        ...lease.params,
      ],
    ),
    // The new receipt is the latest, so the schedule still finds the last start. A repair ends each receipt of an open run.
    sql(
      `DELETE FROM clockify_job_receipts WHERE id IN (
        SELECT id FROM clockify_job_receipts WHERE subject_id = ? AND status <> 'running' AND started_at < ?
        ORDER BY started_at LIMIT ${MAX_RECEIPTS_PER_CLEANUP}
      ) AND EXISTS (SELECT 1 FROM clockify_job_receipts WHERE id = ?)`,
      [subject.id, time - JOB_RECEIPT_DAYS * 86_400_000, receiptId],
    ),
  ]);
  const row = results[changes.length].length === 1 ? results[0].at(0) : undefined;
  return row && { subject: subjectFrom(row, states), kind, owner, receiptId };
}

export function interruption(store: Storage) {
  return { status: "interrupted", error: store.interruptedJobMessage } as const;
}

export async function finishRun<T extends JobStateTableSpec>(
  store: Storage<T>,
  run: JobRun<T>,
  outcome:
    | Exclude<Outcome<unknown>, { status: "succeeded" }>
    | { status: "succeeded"; resultJson: string },
  {
    holder = run.owner,
    countedFrom,
  }: {
    readonly holder?: string;
    /** From when the next period of a scheduled job counts, when it is not the check that started this run. */
    readonly countedFrom?: number;
  } = {},
): Promise<boolean> {
  const { db, states, now } = store;
  const { kind, receiptId, owner } = run;
  const { id, state } = run.subject;
  const canReportProgress = holder === owner && states.moves[state].includes(state);
  const subject = canReportProgress
    ? await readSubject(store, id, run.subject.generation)
    : run.subject;
  if (
    subject?.status !== "running" ||
    subject.generation !== run.subject.generation ||
    subject.runningOwner !== owner ||
    subject.state !== state
  )
    return false;
  const time = now();
  const next = states.kinds[kind][outcome.status];
  const lease = leaseGuard(db, subject, holder, time);
  const guard = sql(
    `${lease.sql} AND EXISTS (SELECT 1 FROM clockify_job_receipts
    WHERE id = ? AND subject_id = ? AND generation = ? AND owner = ? AND status = 'running')`,
    [...lease.params, receiptId, subject.id, subject.generation, owner],
  );
  const result = outcome.status === "succeeded" ? outcome.resultJson : null;
  const error = outcome.status === "succeeded" ? null : outcome.error;
  const [changes, receipts] = await db.atomic([
    changeSubject(states, subject, next, null, time, guard, { kind }),
    sql(
      `UPDATE clockify_job_receipts SET status = ?, finished_at = ?, result_json = ?, error = ?,
         scheduled_at = COALESCE(?, scheduled_at)
      WHERE id = ? AND subject_id = ? AND generation = ? AND owner = ? AND status = 'running'
        AND ${lease.sql}
        AND EXISTS (SELECT 1 FROM clockify_job_subjects WHERE id = ? AND generation = ? AND state = ?
          AND running_owner IS NULL AND revision = ?) RETURNING id`,
      [
        outcome.status,
        time,
        result,
        error,
        countedFrom ?? null,
        receiptId,
        subject.id,
        subject.generation,
        owner,
        ...lease.params,
        subject.id,
        subject.generation,
        next,
        subject.revision + 1,
      ],
    ),
  ]);
  return changes.length === 1 && receipts.length === 1;
}
