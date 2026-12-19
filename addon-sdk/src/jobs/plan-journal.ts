import {
  CLOCKIFY_INSTALLATIONS_TABLE_SQL,
  migrate,
  sql,
  sqlInt,
  sqlText,
  type SqlDatabase,
  type SqlMigration,
} from "../stores/sql";

export const CLOCKIFY_PLAN_JOURNAL_NAMESPACE = "clockify-sdk-plan-journal";

/**
 * Journal rows belong to one installation and are removed with it. They hold opaque keys,
 * fingerprints and entity IDs only, never request payloads or credentials.
 */
export const CLOCKIFY_PLAN_JOURNAL_MIGRATIONS: readonly SqlMigration[] = [
  {
    version: 1,
    description: "Store plan journal records for durable plan apply and resume.",
    statements: [
      CLOCKIFY_INSTALLATIONS_TABLE_SQL,
      `CREATE TABLE IF NOT EXISTS clockify_plan_journal (
        workspace_id TEXT NOT NULL,
        addon_id TEXT NOT NULL,
        journal_key TEXT NOT NULL,
        revision BIGINT NOT NULL CHECK (revision >= 1),
        record TEXT NOT NULL,
        PRIMARY KEY (workspace_id, addon_id, journal_key),
        FOREIGN KEY (workspace_id, addon_id)
          REFERENCES clockify_installations(workspace_id, addon_id) ON DELETE CASCADE
      )`,
    ],
  },
];

export function migratePlanJournal(db: SqlDatabase): Promise<readonly number[]> {
  return migrate(db, {
    namespace: CLOCKIFY_PLAN_JOURNAL_NAMESPACE,
    migrations: CLOCKIFY_PLAN_JOURNAL_MIGRATIONS,
  });
}

/** The record shape of `PlanJournal` in `@apet97/clockify115-sdk/plan`. */
export interface PlanJournalRecord {
  readonly revision: number;
  readonly fingerprint: string;
  readonly state: "pending" | "committed" | "failed" | "reconcile";
  readonly entityId?: string;
  /** A pending record's reservation time, in epoch milliseconds. */
  readonly reservedAt?: number;
  /** A pending or reconcile create's snapshot of the records that matched it when reserved. */
  readonly baseline?: readonly string[];
  /** A reconcile create's one new matching record, waiting to be adopted or rejected. */
  readonly candidate?: string;
}

/** Structurally the `PlanJournal` that `ws.apply(plan, { journal })` accepts. */
export interface SqlPlanJournal {
  read(key: string): Promise<PlanJournalRecord | undefined>;
  compareAndSet(
    key: string,
    expectedRevision: number | undefined,
    next: PlanJournalRecord,
  ): Promise<boolean>;
}

/**
 * A plan journal in the add-on database, shared by every worker of one installation. Each
 * compare-and-set is a single conditional statement, so concurrent workers on SQLite, PostgreSQL
 * or D1 can never both reserve the same mutation. Run `migratePlanJournal` first.
 */
export function sqlPlanJournal(
  db: SqlDatabase,
  installation: { readonly workspaceId: string; readonly addonId: string },
): SqlPlanJournal {
  const scope = [installation.workspaceId, installation.addonId] as const;
  for (const value of scope) {
    if (typeof value !== "string" || !value.trim()) throw new TypeError("Name the installation.");
  }
  return {
    async read(key) {
      const rows = await db.run(
        sql(
          "SELECT revision, record FROM clockify_plan_journal WHERE workspace_id = ? AND addon_id = ? AND journal_key = ?",
          [...scope, key],
        ),
      );
      if (rows.length === 0) return undefined;
      const row = rows[0]!;
      const record = JSON.parse(sqlText(row.record, "record")) as PlanJournalRecord;
      if (record.revision !== sqlInt(row.revision, "revision"))
        throw new Error("The plan journal revision is inconsistent.");
      return record;
    },
    async compareAndSet(key, expectedRevision, next) {
      const record = JSON.stringify(next);
      const rows = await db.run(
        expectedRevision === undefined
          ? sql(
              `INSERT INTO clockify_plan_journal (workspace_id, addon_id, journal_key, revision, record)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT (workspace_id, addon_id, journal_key) DO NOTHING RETURNING journal_key`,
              [...scope, key, next.revision, record],
            )
          : sql(
              `UPDATE clockify_plan_journal SET revision = ?, record = ?
               WHERE workspace_id = ? AND addon_id = ? AND journal_key = ? AND revision = ?
               RETURNING journal_key`,
              [next.revision, record, ...scope, key, expectedRevision],
            ),
      );
      return rows.length === 1;
    },
  };
}
