import { withUuid } from "../stores/uuid";
import {
  CLOCKIFY_INSTALLATIONS_TABLE_SQL,
  CLOCKIFY_JOBS_NAMESPACE,
  migrate,
  type SqlDatabase,
  type SqlMigration,
} from "../stores/sql";

const installation = `FOREIGN KEY (workspace_id, addon_id)
  REFERENCES clockify_installations(workspace_id, addon_id) ON DELETE CASCADE`;
const indexes = [
  `CREATE UNIQUE INDEX IF NOT EXISTS clockify_job_subjects_open_key_idx
      ON clockify_job_subjects(open_key)`,
  `CREATE INDEX IF NOT EXISTS clockify_job_receipts_status_idx
      ON clockify_job_receipts(status, subject_id)`,
];

function tables(version: 1 | 2) {
  const subject =
    version === 1
      ? "FOREIGN KEY (subject_id) REFERENCES clockify_job_subjects(id) ON DELETE CASCADE"
      : `generation TEXT NOT NULL,
       FOREIGN KEY (subject_id, generation) REFERENCES clockify_job_subjects(id, generation) ON DELETE CASCADE`;
  return [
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
      ${
        version === 2
          ? `generation TEXT NOT NULL CHECK(length(generation) = 36),
       creation TEXT NOT NULL DEFAULT 'legacy' CHECK(creation IN ('legacy', 'store', 'admission')),
       UNIQUE(id, generation),`
          : ""
      }
      ${installation}
    )`,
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
      ${subject},
      PRIMARY KEY (subject_id, row_key),
      ${installation}
    )`,
  ];
}

const names = ["subjects", "leases", "receipts", "rows"];
const copySubjects = (uuid: string) =>
  `INSERT INTO clockify_job_subjects SELECT s.*, ${uuid}, 'legacy' FROM clockify_job_subjects_v1 s`;

export const CLOCKIFY_JOB_MIGRATIONS: readonly SqlMigration[] = [
  {
    version: 1,
    description: "Store job subjects, leases, receipts and row outcomes.",
    statements: [CLOCKIFY_INSTALLATIONS_TABLE_SQL, ...tables(1), ...indexes],
  },
  {
    version: 2,
    description: "Give each subject and its dependent rows a shared generation UUID.",
    statements: [
      ...names.map((name) => `ALTER TABLE clockify_job_${name} RENAME TO clockify_job_${name}_v1`),
      ...tables(2),
      withUuid(copySubjects),
      ...names.slice(1).map(
        (name) => `INSERT INTO clockify_job_${name}
        SELECT child.*, s.generation FROM clockify_job_${name}_v1 child
        JOIN clockify_job_subjects s ON s.id = child.subject_id`,
      ),
      ...[...names].reverse().map((name) => `DROP TABLE clockify_job_${name}_v1`),
      ...indexes,
    ],
  },
  {
    version: 3,
    description: "Identify each acquisition and keep extensions private until confirmation.",
    statements: [
      "ALTER TABLE clockify_job_leases ADD COLUMN token TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE clockify_job_leases ADD COLUMN confirmed_until BIGINT NOT NULL DEFAULT 0",
      withUuid(
        (uuid) => `UPDATE clockify_job_leases SET token = ${uuid}, confirmed_until = expires_at`,
      ),
    ],
  },
  {
    version: 4,
    description: "Keep the acquisition ID stable across lease renewals.",
    statements: [
      "ALTER TABLE clockify_job_leases ADD COLUMN acquisition TEXT NOT NULL DEFAULT ''",
      "UPDATE clockify_job_leases SET acquisition = token",
    ],
  },
  {
    version: 5,
    description:
      "Record the lease end by which a row's send must leave, so a takeover reads it back only after that send settled.",
    statements: ["ALTER TABLE clockify_job_rows ADD COLUMN send_by BIGINT"],
  },
  {
    version: 6,
    description: "Find the latest start of a scheduled job without reading all its receipts.",
    statements: [
      `CREATE INDEX IF NOT EXISTS clockify_job_receipts_start_idx
      ON clockify_job_receipts(subject_id, started_at)`,
    ],
  },
  {
    version: 7,
    description:
      "Keep the time of the check that started a scheduled run. Its next period counts from there.",
    statements: ["ALTER TABLE clockify_job_receipts ADD COLUMN scheduled_at BIGINT"],
  },
];

export function migrateJobs(db: SqlDatabase, options: { now?: () => number } = {}) {
  return migrate(db, {
    ...options,
    namespace: CLOCKIFY_JOBS_NAMESPACE,
    migrations: CLOCKIFY_JOB_MIGRATIONS,
  });
}
