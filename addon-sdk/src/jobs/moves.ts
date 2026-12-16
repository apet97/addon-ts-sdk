import { sql, type SqlRow } from "../stores/sql";
import { firstRow } from "./database";
import { leaseGuard } from "./leases";
import type { JobStateTableSpec, State } from "./states";
import {
  changeSubject,
  isOpenConflict,
  readSubject,
  subjectFrom,
  type Storage,
  type SubjectResult,
} from "./subjects";

/** A move away from the running state interrupts the matching job. */
export type JobMove<T extends JobStateTableSpec> = {
  readonly subjectId: string;
  readonly expectedRevision: number;
  readonly expectedOwner?: string;
  readonly data?: unknown;
} & {
  [From in State<T>]: { readonly from: From; readonly to: T["moves"][From][number] };
}[State<T>];

export async function moveSubject<T extends JobStateTableSpec>(
  store: Storage<T>,
  move: JobMove<T>,
): Promise<SubjectResult<T>> {
  const { from, to, subjectId, expectedRevision, expectedOwner, data } = move;
  const { states, db } = store;
  if (!Object.hasOwn(states.moves, from) || !states.moves[from].includes(to)) {
    return { ok: false, reason: "invalid-transition" };
  }
  const subject = await readSubject(store, subjectId);
  if (
    !subject ||
    subject.state !== from ||
    subject.revision !== expectedRevision ||
    (subject.status === "running" ? subject.runningOwner : undefined) !== expectedOwner
  ) {
    return { ok: false, reason: "conflict" };
  }
  const time = store.now();
  const guard =
    subject.status === "running"
      ? leaseGuard(db, subjectId, subject.runningOwner, time)
      : sql("1 = 1");
  try {
    const change = changeSubject(
      states,
      subject,
      to,
      to === from ? (expectedOwner ?? null) : null,
      time,
      guard,
      data,
    );
    let row: SqlRow | undefined;
    if (subject.status === "running" && from !== to) {
      const moved = `EXISTS (SELECT 1 FROM clockify_job_subjects
        WHERE id = ? AND running_owner IS NULL AND state = ? AND revision = ?)`;
      const params = [subjectId, subject.runningOwner, subjectId, to, expectedRevision + 1];
      const [changes] = await db.atomic([
        change,
        sql(
          `UPDATE clockify_job_receipts SET status = 'interrupted', error = ?, finished_at = ?
          WHERE subject_id = ? AND owner = ? AND status = 'running' AND ${moved} AND ${guard.sql}`,
          [store.interruptedJobMessage, time, ...params, ...guard.params],
        ),
        sql(
          `DELETE FROM clockify_job_leases WHERE subject_id = ? AND owner = ? AND ${moved}`,
          params,
        ),
      ]);
      row = changes.at(0);
    } else {
      row = await firstRow(db, change);
    }
    return row
      ? { ok: true, subject: subjectFrom(row, states) }
      : { ok: false, reason: "conflict" };
  } catch (error) {
    if (isOpenConflict(error)) return { ok: false, reason: "open-subject-exists" };
    throw error;
  }
}
