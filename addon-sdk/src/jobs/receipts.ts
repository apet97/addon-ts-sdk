import { leaseGuard } from "./leases";
import { assertNever } from "../shared/assert-never";
import { firstRow, sqlInt, sql, sqlText, type SqlDatabase } from "../stores/sql";
import type { JobStateTableSpec, Kind } from "./states";
import { changeSubject, readSubject, subjectFrom, type JobSubject, type Storage } from "./subjects";

type Outcome<R> =
  | { readonly status: "succeeded"; readonly result: R }
  | { readonly status: "failed"; readonly error: string }
  | { readonly status: "interrupted"; readonly error: string };

export type JobReceipt = {
  readonly id: string;
  readonly subjectId: string;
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

export interface JobRun<T extends JobStateTableSpec> {
  readonly subject: JobSubject<T>;
  readonly kind: Kind<T>;
  readonly owner: string;
  readonly receiptId: string;
}

export async function beginRun<T extends JobStateTableSpec>(
  { db, states, now }: Storage<T>,
  subject: JobSubject<T>,
  kind: Kind<T>,
  owner: string,
): Promise<JobRun<T> | undefined> {
  const time = now();
  const receiptId = crypto.randomUUID();
  const running = states.kinds[kind].running;
  const lease = leaseGuard(db, subject.id, owner, time);
  const guard = sql(
    `${lease.sql}
    AND EXISTS (SELECT 1 FROM clockify_installations WHERE workspace_id = ? AND addon_id = ? AND status = 'ACTIVE')`,
    [...lease.params, subject.workspaceId, subject.addonId],
  );
  const [changes, receipts] = await db.atomic([
    changeSubject(states, subject, running, owner, time, guard),
    sql(
      `INSERT INTO clockify_job_receipts
      (id, subject_id, workspace_id, addon_id, kind, owner, status, started_at)
      SELECT ?, id, workspace_id, addon_id, ?, running_owner, 'running', ? FROM clockify_job_subjects
      WHERE id = ? AND running_owner = ? AND state = ? AND revision = ?
        AND ${lease.sql} RETURNING id`,
      [receiptId, kind, time, subject.id, owner, running, subject.revision + 1, ...lease.params],
    ),
  ]);
  const row = receipts.length === 1 ? changes.at(0) : undefined;
  return row && { subject: subjectFrom(row, states), kind, owner, receiptId };
}

export function interruption(store: Storage) {
  return { status: "interrupted", error: store.interruptedJobMessage } as const;
}

export async function finishRun<T extends JobStateTableSpec>(
  store: Storage<T>,
  run: JobRun<T>,
  outcome:
    | { status: "succeeded"; resultJson: string }
    | { status: "failed" | "interrupted"; error: string },
  holder = run.owner,
): Promise<boolean> {
  const { db, states, now } = store;
  const { kind, receiptId, owner } = run;
  const { id, state } = run.subject;
  const canReportProgress = holder === owner && states.moves[state].includes(state);
  const subject = canReportProgress ? await readSubject(store, id) : run.subject;
  if (subject?.status !== "running" || subject.runningOwner !== owner || subject.state !== state)
    return false;
  const time = now();
  const next = states.kinds[kind][outcome.status];
  const endingOwnRun = outcome.status === "interrupted" && holder === owner;
  const lease = leaseGuard(db, subject.id, holder, endingOwnRun ? "owner-only" : time);
  const guard = sql(
    `${lease.sql} AND EXISTS (SELECT 1 FROM clockify_job_receipts
    WHERE id = ? AND subject_id = ? AND owner = ? AND status = 'running')`,
    [...lease.params, receiptId, subject.id, owner],
  );
  const result = outcome.status === "succeeded" ? outcome.resultJson : null;
  const error = outcome.status === "succeeded" ? null : outcome.error;
  const [changes, receipts] = await db.atomic([
    changeSubject(states, subject, next, null, time, guard),
    sql(
      `UPDATE clockify_job_receipts SET status = ?, finished_at = ?, result_json = ?, error = ?
      WHERE id = ? AND subject_id = ? AND owner = ? AND status = 'running'
        AND ${lease.sql}
        AND EXISTS (SELECT 1 FROM clockify_job_subjects WHERE id = ? AND state = ?
          AND running_owner IS NULL AND revision = ?) RETURNING id`,
      [
        outcome.status,
        time,
        result,
        error,
        receiptId,
        subject.id,
        owner,
        ...lease.params,
        subject.id,
        next,
        subject.revision + 1,
      ],
    ),
  ]);
  return changes.length === 1 && receipts.length === 1;
}
