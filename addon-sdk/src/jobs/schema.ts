import {
  CLOCKIFY_INSTALLATIONS_TABLE_SQL,
  CLOCKIFY_JOBS_NAMESPACE,
  migrate,
  type SqlDatabase,
  type SqlMigration,
} from "../stores/sql";

const installation = `FOREIGN KEY (workspace_id, addon_id)
  REFERENCES clockify_installations(workspace_id, addon_id) ON DELETE CASCADE`;
const subject = `FOREIGN KEY (subject_id) REFERENCES clockify_job_subjects(id) ON DELETE CASCADE`;

export const CLOCKIFY_JOB_MIGRATIONS: readonly SqlMigration[] = [
  {
    version: 1,
    description: "Store job subjects, leases, receipts and row outcomes.",
    statements: [
      CLOCKIFY_INSTALLATIONS_TABLE_SQL,
      `CREATE TABLE IF NOT EXISTS clockify_job_subjects (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      addon_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      state TEXT NOT NULL,
      revision BIGINT NOT NULL CHECK (revision >= 0 AND revision <= 9007199254740991),
      running_owner TEXT,
      open_key TEXT,
      data_json TEXT NOT NULL,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL,
      ${installation}
    )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS clockify_job_subjects_open_key_idx
      ON clockify_job_subjects(open_key)`,
      `CREATE TABLE IF NOT EXISTS clockify_job_leases (
      subject_id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      addon_id TEXT NOT NULL,
      owner TEXT NOT NULL,
      expires_at BIGINT NOT NULL,
      ${subject},
      ${installation}
    )`,
      `CREATE TABLE IF NOT EXISTS clockify_job_receipts (
      id TEXT PRIMARY KEY,
      subject_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      addon_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      owner TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'interrupted')),
      started_at BIGINT NOT NULL,
      finished_at BIGINT,
      result_json TEXT,
      error TEXT,
      ${subject},
      ${installation}
    )`,
      `CREATE INDEX IF NOT EXISTS clockify_job_receipts_status_idx
      ON clockify_job_receipts(status, subject_id)`,
      `CREATE TABLE IF NOT EXISTS clockify_job_rows (
      subject_id TEXT NOT NULL,
      row_key TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      addon_id TEXT NOT NULL,
      marker TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'created', 'refused', 'possibly-committed')),
      attempt TEXT CHECK (attempt IS NULL OR attempt IN ('unsent', 'sent')),
      owner TEXT,
      target_id TEXT,
      reason TEXT,
      updated_at BIGINT NOT NULL,
      PRIMARY KEY (subject_id, row_key),
      ${subject},
      ${installation}
    )`,
    ],
  },
];

export function migrateJobs(db: SqlDatabase, options: { now?: () => number } = {}) {
  return migrate(db, {
    ...options,
    namespace: CLOCKIFY_JOBS_NAMESPACE,
    migrations: CLOCKIFY_JOB_MIGRATIONS,
  });
}
