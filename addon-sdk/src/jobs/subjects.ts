import {
  firstRow,
  sqlInt,
  sql,
  sqlText,
  type SqlDatabase,
  type SqlStatement,
  type SqlRow,
} from "../stores/sql";
import type { JobStateTableSpec, Kind, State } from "./states";

export interface Storage<T extends JobStateTableSpec = JobStateTableSpec> {
  readonly db: SqlDatabase;
  readonly now: () => number;
  readonly states: T;
  readonly interruptedJobMessage: string;
}

export interface NewSubject<T extends JobStateTableSpec> {
  readonly id?: string;
  readonly workspaceId: string;
  readonly addonId: string;
  readonly kind: Kind<T>;
  readonly data?: unknown;
}

export type JobSubject<T extends JobStateTableSpec = JobStateTableSpec> = {
  readonly id: string;
  readonly workspaceId: string;
  readonly addonId: string;
  readonly kind: Kind<T>;
  readonly state: State<T>;
  readonly revision: number;
  readonly data: unknown;
  readonly createdAt: number;
  readonly updatedAt: number;
} & (
  { readonly status: "unowned" } | { readonly status: "running"; readonly runningOwner: string }
);

export type SubjectResult<T extends JobStateTableSpec> =
  | { readonly ok: true; readonly subject: JobSubject<T> }
  | {
      readonly ok: false;
      readonly reason:
        | "subject-exists"
        | "open-subject-exists"
        | "installation-removed"
        | "invalid-kind"
        | "invalid-transition"
        | "conflict";
    };

export function openKey(
  table: JobStateTableSpec,
  input: { workspaceId: string; addonId: string; kind: string },
  state: string,
) {
  const limit = table.oneOpenPerWorkspace;
  if (!limit || !table.open.includes(state)) return null;
  const { workspaceId, addonId, kind } = input;
  if (limit === true) return JSON.stringify([workspaceId, addonId]);
  return limit.includes(kind) ? JSON.stringify([workspaceId, addonId, kind]) : null;
}

export function subjectFrom<T extends JobStateTableSpec>(row: SqlRow, table: T): JobSubject<T> {
  const state = sqlText(row.state, "state");
  const kind = sqlText(row.kind, "kind");
  if (!table.states.includes(state) || !Object.hasOwn(table.kinds, kind)) {
    throw new Error(`Unknown job kind or state: ${kind}, ${state}.`);
  }
  return {
    id: sqlText(row.id, "id"),
    workspaceId: sqlText(row.workspace_id, "workspace_id"),
    addonId: sqlText(row.addon_id, "addon_id"),
    kind: kind as Kind<T>,
    state,
    revision: sqlInt(row.revision, "revision"),
    data: JSON.parse(sqlText(row.data_json, "data_json")),
    createdAt: sqlInt(row.created_at, "created_at"),
    updatedAt: sqlInt(row.updated_at, "updated_at"),
    ...(row.running_owner === null
      ? { status: "unowned" }
      : { status: "running", runningOwner: sqlText(row.running_owner, "running_owner") }),
  };
}

export async function createSubject<T extends JobStateTableSpec>(
  { db, states, now }: Storage<T>,
  input: NewSubject<T>,
): Promise<SubjectResult<T>> {
  const { id = crypto.randomUUID(), workspaceId, addonId, kind } = input;
  if (!Object.hasOwn(states.kinds, kind)) return { ok: false, reason: "invalid-kind" };
  const time = now();
  const row = await firstRow(
    db,
    sql(
      `INSERT INTO clockify_job_subjects
      (id, workspace_id, addon_id, kind, state, revision, open_key, data_json, created_at, updated_at)
      SELECT ?, workspace_id, addon_id, ?, ?, 0, ?, ?, ?, ? FROM clockify_installations
      WHERE workspace_id = ? AND addon_id = ?
      ON CONFLICT DO NOTHING RETURNING *`,
      [
        id,
        kind,
        states.initial,
        openKey(states, input, states.initial),
        JSON.stringify(input.data === undefined ? {} : input.data),
        time,
        time,
        workspaceId,
        addonId,
      ],
    ),
  );
  if (row) return { ok: true, subject: subjectFrom(row, states) };
  const conflict = await firstRow(
    db,
    sql(
      `SELECT CASE WHEN EXISTS (SELECT 1 FROM clockify_job_subjects WHERE id = ?) THEN 1 ELSE 0 END AS duplicate
       FROM clockify_installations WHERE workspace_id = ? AND addon_id = ?`,
      [id, workspaceId, addonId],
    ),
  );
  if (!conflict) return { ok: false, reason: "installation-removed" };
  return {
    ok: false,
    reason: sqlInt(conflict.duplicate, "duplicate") ? "subject-exists" : "open-subject-exists",
  };
}

export async function readSubject<T extends JobStateTableSpec>(
  { db, states }: Storage<T>,
  id: string,
): Promise<JobSubject<T> | undefined> {
  const row = await firstRow(db, sql("SELECT * FROM clockify_job_subjects WHERE id = ?", [id]));
  return row && subjectFrom(row, states);
}

export function changeSubject<T extends JobStateTableSpec>(
  states: T,
  subject: JobSubject<T>,
  to: string,
  owner: string | null,
  time: number,
  guard: SqlStatement,
  data?: unknown,
): SqlStatement {
  const { id, state, revision, workspaceId, addonId } = subject;
  const running = subject.status === "running";
  return sql(
    `UPDATE clockify_job_subjects
        SET state = ?, revision = revision + 1, running_owner = ?, open_key = ?,
            updated_at = ?, data_json = COALESCE(?, data_json)
      WHERE id = ? AND workspace_id = ? AND addon_id = ? AND state = ? AND revision = ?
        AND revision < ?
        AND running_owner ${running ? "= ?" : "IS NULL"}
        AND ${guard.sql}
      RETURNING *`,
    [
      to,
      owner,
      openKey(states, subject, to),
      time,
      data === undefined ? null : JSON.stringify(data),
      id,
      workspaceId,
      addonId,
      state,
      revision,
      owner === null ? Number.MAX_SAFE_INTEGER : Number.MAX_SAFE_INTEGER - 1,
      ...(running ? [subject.runningOwner] : []),
      ...guard.params,
    ],
  );
}

export function isOpenConflict(error: unknown) {
  return (
    error instanceof Error &&
    (("constraint" in error && error.constraint === "clockify_job_subjects_open_key_idx") ||
      error.message.includes("UNIQUE constraint failed: clockify_job_subjects.open_key"))
  );
}
