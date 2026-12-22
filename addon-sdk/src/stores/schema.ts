import { brandClass } from "../shared/brand";
import type {
  ClockifyInstallationContext,
  ClockifyInstallationDeleteInput,
  ClockifyInstallationDeleteResult,
  ClockifyInstallationStore,
} from "../clockify/clockify-installation-store";
import {
  isClockifyInstalledLifecyclePayload,
  type ClockifyLifecycleStatus,
} from "../clockify/clockify-lifecycle";
import type {
  ClockifyIdempotencyLeaseStore,
  ClockifyIdempotencyLeaseStoreOptions,
  ClockifyLeaseClaimState,
} from "../clockify/clockify-webhook-idempotency";
import { isCanonicalLoopbackUrlString, isHttpsOrLoopbackHttp } from "../shared/loopback";
import { withUuid } from "./uuid";
import {
  CLOCKIFY_INSTALLATIONS_TABLE_SQL,
  defineInstallationTable,
  CLOCKIFY_SDK_NAMESPACE,
  firstRow,
  migrate,
  sql,
  sqlInt,
  sqlOptionalText,
  sqlText,
  type SqlDatabase,
  type SqlMigration,
  type SqlRow,
  type SqlStatement,
} from "./sql";

export { CLOCKIFY_SDK_NAMESPACE, defineInstallationTable, migrate, sql } from "./sql";
export type { SqlDatabase, SqlMigration, SqlRow, SqlStatement, SqlValue } from "./sql";

const installationKey = "workspace_id, addon_id";
const installationWhere = "workspace_id = ? AND addon_id = ?";
const scopedKey = `${installationKey}, lease_key`;
const scopedWhere = `${installationWhere} AND lease_key = ?`;

const scopedTable = "clockify_installation_webhook_leases";
const leaseColumns =
  "workspace_id, addon_id, lease_key, owner, expires_at, status, dirty, updated_at";
const expiryIndex = `CREATE INDEX IF NOT EXISTS clockify_installation_completions_expiry
       ON clockify_installation_webhook_leases(${installationKey}, expires_at)
       WHERE status = 'completed' AND expires_at <> -1`;

function leaseTable(name: string, namespaced: boolean) {
  const modeColumns = `,
          mode TEXT NOT NULL CHECK (mode IN ('once', 'reconcile')),
          confirmed_until BIGINT NOT NULL DEFAULT 0`;
  return defineInstallationTable({
    name,
    columnsSql: `lease_key TEXT NOT NULL,
          owner TEXT,
          expires_at BIGINT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'idle')),
          dirty INTEGER NOT NULL DEFAULT 0 CHECK (dirty IN (0, 1)),
          updated_at BIGINT NOT NULL${namespaced ? modeColumns : ""}`,
    primaryKeySql: namespaced ? scopedKey + ", mode" : scopedKey,
  });
}

function migrateScopedLeases(name: string, mode: string) {
  return [
    leaseTable(name, true),
    `INSERT INTO ${name} (${leaseColumns}, mode, confirmed_until)
     SELECT ${leaseColumns}, ${mode}, expires_at FROM ${scopedTable}`,
    `DROP TABLE ${scopedTable}`,
    `ALTER TABLE ${name} RENAME TO ${scopedTable}`,
    expiryIndex,
  ];
}

const settingsColumns = `revision BIGINT NOT NULL CHECK (revision >= 0 AND revision <= 9007199254740991),
          data_json TEXT NOT NULL,
          updated_at BIGINT NOT NULL`;

export const CLOCKIFY_SDK_MIGRATIONS: readonly SqlMigration[] = [
  {
    version: 1,
    statements: [
      CLOCKIFY_INSTALLATIONS_TABLE_SQL,
      defineInstallationTable({
        name: "clockify_settings",
        columnsSql: settingsColumns,
        primaryKeySql: installationKey,
      }),
      `CREATE TABLE IF NOT EXISTS clockify_webhook_leases (
        lease_key TEXT PRIMARY KEY,
        owner TEXT NOT NULL,
        expires_at BIGINT NOT NULL,
        completed INTEGER NOT NULL CHECK (completed IN (0, 1)),
        completed_order BIGINT NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS clockify_leases_expiry ON clockify_webhook_leases(expires_at) WHERE expires_at <> -1",
      "CREATE INDEX IF NOT EXISTS clockify_leases_fifo ON clockify_webhook_leases(completed_order) WHERE completed = 1",
      leaseTable("clockify_installation_webhook_leases", false),
      expiryIndex,
    ],
  },
  {
    version: 2,
    description: "Keep reconciliation separate from completed once-only deliveries.",
    statements: migrateScopedLeases(
      "clockify_webhook_modes",
      "CASE WHEN status = 'idle' OR dirty = 1 THEN 'reconcile' ELSE 'once' END",
    ),
  },
  {
    version: 3,
    description: "Bind settings to one installation generation across deletion and reinstallation.",
    statements: [
      "ALTER TABLE clockify_installations ADD COLUMN generation TEXT CHECK (length(generation) = 36)",
      withUuid((uuid) => `UPDATE clockify_installations SET generation = ${uuid}`),
      `CREATE UNIQUE INDEX clockify_installations_generation_idx
         ON clockify_installations(${installationKey}, generation)`,
      `CREATE TABLE clockify_settings_v3 (
        workspace_id TEXT NOT NULL, addon_id TEXT NOT NULL, generation TEXT NOT NULL,
        ${settingsColumns},
        PRIMARY KEY (${installationKey}),
        FOREIGN KEY (${installationKey}, generation)
          REFERENCES clockify_installations(${installationKey}, generation) ON DELETE CASCADE
      )`,
      `INSERT INTO clockify_settings_v3
        SELECT s.workspace_id, s.addon_id, i.generation, s.revision, s.data_json, s.updated_at
        FROM clockify_settings s JOIN clockify_installations i USING (${installationKey})`,
      "DROP TABLE clockify_settings",
      "ALTER TABLE clockify_settings_v3 RENAME TO clockify_settings",
    ],
  },
  {
    version: 4,
    description: "Backfill confirmed webhook deadlines for databases already on v2 or v3.",
    statements: migrateScopedLeases("clockify_webhook_deadlines", "mode"),
  },
];

export interface ClockifyStoreOptions extends ClockifyIdempotencyLeaseStoreOptions {
  readonly now?: () => number;
}

export interface SqlInstallationStore extends ClockifyInstallationStore {
  getStatus(
    workspaceId: string,
    addonId: string,
    expectedGeneration?: string,
  ): Promise<ClockifyLifecycleStatus | null>;
  setStatus(
    workspaceId: string,
    addonId: string,
    status: ClockifyLifecycleStatus,
  ): Promise<boolean>;
}

function checkServiceUrl(value: string, field: "apiUrl" | "backendUrl"): void {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (
    !url ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !isHttpsOrLoopbackHttp(url) ||
    (field === "backendUrl" && url.protocol === "http:" && !isCanonicalLoopbackUrlString(value))
  ) {
    throw new Error(`Invalid Clockify ${field}.`);
  }
}

function decodeInstallation(row: SqlRow): ClockifyInstallationContext {
  const backendUrl = sqlOptionalText(row.backend_url, "backend_url");
  const hooks = sqlOptionalText(row.webhooks_json, "webhooks_json");
  const record = {
    workspaceId: sqlText(row.workspace_id, "workspace_id"),
    addonId: sqlText(row.addon_id, "addon_id"),
    addonUserId: sqlText(row.addon_user_id, "addon_user_id"),
    asUser: sqlText(row.as_user, "as_user"),
    apiUrl: sqlText(row.api_url, "api_url"),
    authToken: sqlText(row.auth_token, "auth_token"),
    installedAt: sqlInt(row.installed_at, "installed_at"),
    ...(backendUrl === undefined ? {} : { backendUrl }),
    ...(hooks === undefined ? {} : { webhooks: JSON.parse(hooks) as unknown }),
  };
  if (!isClockifyInstalledLifecyclePayload(record)) throw new Error("Invalid stored installation.");
  return record;
}

async function jobLocks(db: SqlDatabase, ids: readonly string[]): Promise<SqlStatement[]> {
  if (db.dialect !== "postgres") return [];
  const [{ present }] = await db.run(
    sql("SELECT to_regclass('clockify_job_leases') IS NOT NULL AS present"),
  );
  if (!present) return [];
  return [
    sql(
      `SELECT 1 FROM clockify_job_leases WHERE ${installationWhere} ORDER BY subject_id FOR UPDATE`,
      ids,
    ),
    sql(
      `SELECT 1 FROM clockify_job_subjects WHERE ${installationWhere} ORDER BY id FOR UPDATE`,
      ids,
    ),
  ];
}

const UNINSTALL_ATTEMPTS = 3;

function isTransactionConflict(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error.code === "40P01" || error.code === "40001")
  );
}

async function removeInstallation(
  db: SqlDatabase,
  { workspaceId, addonId, installedAt }: ClockifyInstallationDeleteInput,
): Promise<ClockifyInstallationDeleteResult> {
  const ids = [workspaceId, addonId];
  const locks = await jobLocks(db, ids);
  const remove = `DELETE FROM clockify_installations WHERE ${installationWhere}`;
  if (installedAt === undefined) {
    const [rows] = (
      await db.atomic([...locks, sql(`${remove} RETURNING installed_at`, ids)])
    ).slice(locks.length);
    return rows.length ? "deleted" : "missing";
  }
  const params = [...ids, sqlInt(installedAt, "installedAt")];
  const [removed, stale] = (
    await db.atomic([
      ...locks,
      sql(`${remove} AND installed_at = ? RETURNING installed_at`, params),
      sql(
        `SELECT 1 FROM clockify_installations WHERE ${installationWhere} AND installed_at <> ?`,
        params,
      ),
    ])
  ).slice(locks.length);
  if (removed.length) return "deleted";
  return stale.length ? "stale" : "missing";
}

function installationStore(db: SqlDatabase, now: () => number): SqlInstallationStore {
  return {
    async load(workspaceId, addonId) {
      const row = await firstRow(
        db,
        sql(`SELECT * FROM clockify_installations WHERE ${installationWhere}`, [
          workspaceId,
          addonId,
        ]),
      );
      return row ? decodeInstallation(row) : null;
    },
    async save(record) {
      if (!isClockifyInstalledLifecyclePayload(record))
        throw new Error("Invalid Clockify installation.");
      checkServiceUrl(record.apiUrl, "apiUrl");
      if (record.backendUrl !== undefined) checkServiceUrl(record.backendUrl, "backendUrl");
      await db.run(
        sql(
          `INSERT INTO clockify_installations
          (${installationKey}, addon_user_id, as_user, api_url, backend_url, auth_token, webhooks_json, installed_at, updated_at, generation)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (${installationKey}) DO UPDATE SET
           addon_user_id = excluded.addon_user_id, as_user = excluded.as_user,
           api_url = excluded.api_url, backend_url = excluded.backend_url,
           auth_token = excluded.auth_token, webhooks_json = excluded.webhooks_json,
           status = CASE WHEN excluded.installed_at > clockify_installations.installed_at
                         THEN 'ACTIVE' ELSE clockify_installations.status END,
           installed_at = excluded.installed_at, updated_at = excluded.updated_at
         WHERE excluded.installed_at >= clockify_installations.installed_at`,
          [
            record.workspaceId,
            record.addonId,
            record.addonUserId,
            record.asUser,
            record.apiUrl,
            record.backendUrl ?? null,
            record.authToken,
            record.webhooks === undefined ? null : JSON.stringify(record.webhooks),
            sqlInt(record.installedAt, "installedAt"),
            now(),
            crypto.randomUUID(),
          ],
        ),
      );
    },
    async delete(input) {
      for (let attempt = 1; ; attempt++) {
        try {
          return await removeInstallation(db, input);
        } catch (error) {
          if (attempt === UNINSTALL_ATTEMPTS || !isTransactionConflict(error)) throw error;
        }
      }
    },
    async getStatus(workspaceId, addonId, expectedGeneration) {
      const row = await firstRow(
        db,
        sql(
          `SELECT status FROM clockify_installations WHERE ${installationWhere}${
            expectedGeneration === undefined ? "" : " AND generation = ?"
          }`,
          [workspaceId, addonId, ...(expectedGeneration === undefined ? [] : [expectedGeneration])],
        ),
      );
      if (!row) return null;
      if (row.status === "ACTIVE" || row.status === "INACTIVE") return row.status;
      throw new Error("Invalid stored installation status.");
    },
    async setStatus(workspaceId, addonId, status) {
      const rows = await db.run(
        sql(
          `UPDATE clockify_installations SET status = ?, updated_at = ? WHERE ${installationWhere} RETURNING status`,
          [status, now(), workspaceId, addonId],
        ),
      );
      return rows.length > 0;
    },
  };
}

type InstallationId = Pick<ClockifyInstallationContext, "workspaceId" | "addonId">;
type SettingsValues = Readonly<Record<string, unknown>>;

export type ClockifySettingsSaveResult =
  | { readonly ok: true; readonly revision: number }
  | { readonly ok: false; readonly reason: "missing-installation" | "revision-conflict" };

/**
 * The installation that a write belongs to, as the source of an `INSERT … SELECT`. An uninstall that overtakes the write
 * leaves nothing to insert. PostgreSQL holds the row, so an uninstall waits for a write that has started.
 */
export function installationSource(db: SqlDatabase, guard = ""): string {
  return `FROM clockify_installations WHERE ${installationWhere}${guard}${db.dialect === "postgres" ? " FOR KEY SHARE" : ""}`;
}

function settingsStore(db: SqlDatabase, now: () => number) {
  return {
    async load(workspaceId: string, addonId: string) {
      const row = await firstRow(
        db,
        sql(
          `SELECT i.generation, COALESCE(s.revision, 0) AS revision, COALESCE(s.data_json, '{}') AS data_json
           FROM clockify_installations i LEFT JOIN clockify_settings s
             ON s.workspace_id = i.workspace_id AND s.addon_id = i.addon_id AND s.generation = i.generation
           WHERE i.workspace_id = ? AND i.addon_id = ?`,
          [workspaceId, addonId],
        ),
      );
      if (!row) return null;
      const values: unknown = JSON.parse(sqlText(row.data_json, "data_json"));
      if (!values || typeof values !== "object" || Array.isArray(values)) {
        throw new Error("Invalid stored settings.");
      }
      return {
        generation: sqlText(row.generation, "generation"),
        revision: sqlInt(row.revision, "revision"),
        values: values as SettingsValues,
      } as const;
    },
    async save({
      workspaceId,
      addonId,
      expectedGeneration,
      expectedRevision,
      values,
    }: InstallationId & {
      readonly expectedGeneration: string;
      readonly expectedRevision: number;
      readonly values: SettingsValues;
    }): Promise<ClockifySettingsSaveResult> {
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
        throw new RangeError("expectedRevision must be a nonnegative safe integer.");
      }
      if (typeof expectedGeneration !== "string" || !expectedGeneration)
        throw new TypeError("Pass the generation returned by settings.load as expectedGeneration.");
      const ids = [workspaceId, addonId];
      const data = JSON.stringify(values);
      if (!data || !data.startsWith("{")) throw new TypeError("Expected a settings object.");
      const params = [data, now(), ...ids, expectedGeneration];
      const write =
        expectedRevision === 0
          ? sql(
              `INSERT INTO clockify_settings (${installationKey}, generation, revision, data_json, updated_at)
               SELECT ${installationKey}, generation, 1, ?, ? ${installationSource(db, " AND generation = ?")}
               ON CONFLICT (${installationKey}) DO NOTHING RETURNING revision`,
              params,
            )
          : sql(
              `UPDATE clockify_settings SET data_json = ?, updated_at = ?, revision = revision + 1
               WHERE ${installationWhere} AND generation = ? AND revision = ? AND revision < 9007199254740991
               RETURNING revision`,
              [...params, expectedRevision],
            );
      const [saved, installation] = await db.atomic([
        write,
        sql(`SELECT 1 FROM clockify_installations WHERE ${installationWhere}`, ids),
      ]);
      if (saved.length) return { ok: true, revision: sqlInt(saved[0].revision, "revision") };
      return {
        ok: false,
        reason: installation.length ? "revision-conflict" : "missing-installation",
      };
    },
  };
}

function assertDuration(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${field} must be a positive safe integer.`);
  }
}

function leaseDeadline(key: string, owner: string, leaseMs: number, time: number): number {
  if (!key.trim() || !owner.trim()) throw new Error("Lease key and owner must not be empty.");
  assertDuration(leaseMs, "leaseMs");
  return sqlInt(time + leaseMs, "lease deadline");
}

export class WebhookLeaseExpiredError extends Error {
  static {
    brandClass(this, "WebhookLeaseExpiredError");
  }

  override readonly name = "WebhookLeaseExpiredError";
}

function liveClaim<T extends "acquired" | "dirty" | "in_progress">(
  state: T,
  now: () => number,
  expires: number,
): T {
  if (now() < expires) return state;
  throw new WebhookLeaseExpiredError("The Clockify webhook lease expired during acquisition.");
}

function completedDeadline(time: number, ttl?: number): number {
  if (ttl === undefined) return -1;
  assertDuration(ttl, "completedTtlMs");
  return sqlInt(time + ttl, "completion deadline");
}

export interface SqlWebhookLeaseStore extends ClockifyIdempotencyLeaseStore {
  claimState(key: string, owner: string, leaseMs: number): Promise<ClockifyLeaseClaimState>;
  size(): Promise<number>;
}

function prune(time: number) {
  return sql("DELETE FROM clockify_webhook_leases WHERE expires_at <> -1 AND expires_at <= ?", [
    time,
  ]);
}

function webhookLeaseStore(
  db: SqlDatabase,
  now: () => number,
  { maxCompletedEntries: cap, completedTtlMs }: ClockifyStoreOptions,
): SqlWebhookLeaseStore {
  async function claimState(
    key: string,
    owner: string,
    leaseMs: number,
  ): Promise<ClockifyLeaseClaimState> {
    const time = now();
    const expires = leaseDeadline(key, owner, leaseMs, time);
    const [, claimed, [current]] = await db.atomic([
      prune(time),
      sql(
        `INSERT INTO clockify_webhook_leases (lease_key, owner, expires_at, completed, completed_order)
           VALUES (?, ?, ?, 0, 0)
           ON CONFLICT (lease_key) DO UPDATE SET owner = excluded.owner,
             expires_at = excluded.expires_at, completed = 0, completed_order = 0
           WHERE clockify_webhook_leases.expires_at <> -1 AND clockify_webhook_leases.expires_at <= ?
           RETURNING lease_key`,
        [key, owner, expires, time],
      ),
      sql("SELECT completed, expires_at FROM clockify_webhook_leases WHERE lease_key = ?", [key]),
    ]);
    if (claimed.length) return liveClaim("acquired", now, expires);
    return sqlInt(current.completed, "completed") === 1
      ? "completed"
      : liveClaim("in_progress", now, sqlInt(current.expires_at, "expires_at"));
  }

  async function release(key: string, owner: string, time = now()): Promise<boolean> {
    const [, released] = await db.atomic([
      prune(time),
      sql(
        `DELETE FROM clockify_webhook_leases
           WHERE lease_key = ? AND owner = ? AND completed = 0 AND expires_at > ? RETURNING lease_key`,
        [key, owner, time],
      ),
    ]);
    return released.length > 0;
  }

  return {
    claimState,
    async claim(key, owner, leaseMs) {
      return (await claimState(key, owner, leaseMs)) === "acquired";
    },
    async complete(key, owner, ttl = completedTtlMs) {
      const time = now();
      const expires = completedDeadline(time, ttl);
      if (cap === 0) return release(key, owner, time);
      const statements = [prune(time)];
      if (cap !== undefined && db.dialect === "postgres") {
        statements.unshift(
          sql(
            "SELECT pg_advisory_xact_lock(hashtext('clockify_webhook_leases:fifo'), 'clockify_webhook_leases'::regclass::oid::int)",
          ),
        );
      }
      const resultIndex = statements.length;
      statements.push(
        sql(
          `UPDATE clockify_webhook_leases SET completed = 1, expires_at = ?,
           completed_order = (SELECT COALESCE(MAX(completed_order), 0) + 1
                              FROM clockify_webhook_leases WHERE completed = 1)
         WHERE lease_key = ? AND owner = ? AND completed = 0 AND expires_at > ?
         RETURNING lease_key`,
          [expires, key, owner, time],
        ),
      );
      if (cap !== undefined) {
        statements.push(
          sql(
            `DELETE FROM clockify_webhook_leases WHERE completed = 1 AND lease_key NOT IN
           (SELECT lease_key FROM clockify_webhook_leases WHERE completed = 1
            ORDER BY completed_order DESC LIMIT ?)`,
            [cap],
          ),
        );
      }
      return (await db.atomic(statements))[resultIndex].length > 0;
    },
    release,
    async size() {
      const [, [row]] = await db.atomic([
        prune(now()),
        sql("SELECT COUNT(*) AS size FROM clockify_webhook_leases"),
      ]);
      return sqlInt(row.size, "size");
    },
  };
}

export interface ReconcileLeaseInput extends InstallationId {
  readonly key: string;
  readonly owner: string;
  readonly leaseMs: number;
}

const running = `${scopedTable}.status = 'running' AND ${scopedTable}.confirmed_until > excluded.updated_at`;
const owned = `${scopedWhere} AND status = 'running' AND owner = ? AND confirmed_until > ?`;

function scopedLeaseStore(db: SqlDatabase, now: () => number, completedTtlMs?: number) {
  const insert = (
    mode: "once" | "reconcile",
  ) => `INSERT INTO ${scopedTable} (${scopedKey}, mode, owner, expires_at, confirmed_until, status, dirty, updated_at)
    SELECT ${installationKey}, ?, '${mode}', ?, ?, ?, 'running', 0, ? ${installationSource(db)}
    ON CONFLICT (${scopedKey}, mode) DO UPDATE SET status = 'running', updated_at = excluded.updated_at`;

  function once(workspaceId: string, addonId: string): Omit<SqlWebhookLeaseStore, "size"> {
    const ids = [workspaceId, addonId];
    async function claimState(
      key: string,
      owner: string,
      leaseMs: number,
    ): Promise<ClockifyLeaseClaimState> {
      const time = now();
      const expires = leaseDeadline(key, owner, leaseMs, time);
      const [claimed, existing] = await db.atomic([
        sql(
          `${insert("once")}, owner = excluded.owner, expires_at = excluded.expires_at,
             confirmed_until = excluded.confirmed_until, dirty = 0
             WHERE ${scopedTable}.status = 'idle' OR
               (${scopedTable}.confirmed_until <> -1 AND ${scopedTable}.confirmed_until <= excluded.updated_at)
             RETURNING lease_key`,
          [key, owner, expires, expires, time, ...ids],
        ),
        sql(
          `SELECT status, confirmed_until FROM ${scopedTable} WHERE ${scopedWhere} AND mode = 'once'`,
          [...ids, key],
        ),
      ]);
      if (claimed.length) return liveClaim("acquired", now, expires);
      if (!existing.length) throw new Error("Missing Clockify installation.");
      return existing[0].status === "completed"
        ? "completed"
        : liveClaim("in_progress", now, sqlInt(existing[0].confirmed_until, "confirmed_until"));
    }
    return {
      claimState,
      async claim(key, owner, leaseMs) {
        return (await claimState(key, owner, leaseMs)) === "acquired";
      },
      async complete(key, owner, ttl = completedTtlMs) {
        const time = now();
        const expires = completedDeadline(time, ttl);
        const [rows] = await db.atomic([
          sql(
            `UPDATE ${scopedTable} SET status = 'completed', owner = NULL, dirty = 0,
            expires_at = ?, confirmed_until = ?, updated_at = ? WHERE ${owned} AND mode = 'once' RETURNING lease_key`,
            [expires, expires, time, ...ids, key, owner, time],
          ),
          sql(
            `DELETE FROM ${scopedTable} WHERE ${installationWhere}
             AND status = 'completed' AND expires_at <> -1 AND expires_at <= ?`,
            [...ids, time],
          ),
        ]);
        return rows.length > 0;
      },
      async release(key, owner) {
        const rows = await db.run(
          sql(`DELETE FROM ${scopedTable} WHERE ${owned} AND mode = 'once' RETURNING lease_key`, [
            ...ids,
            key,
            owner,
            now(),
          ]),
        );
        return rows.length > 0;
      },
    };
  }

  return {
    once,
    async startReconcile({
      workspaceId,
      addonId,
      key,
      owner,
      leaseMs,
    }: ReconcileLeaseInput): Promise<"acquired" | "dirty" | "missing-installation"> {
      const time = now();
      const expires = leaseDeadline(key, owner, leaseMs, time);
      const row = await firstRow(
        db,
        sql(
          `${insert("reconcile")},
          owner = CASE WHEN ${running} THEN ${scopedTable}.owner ELSE excluded.owner END,
          expires_at = CASE WHEN ${running} THEN ${scopedTable}.expires_at ELSE excluded.expires_at END,
          confirmed_until = CASE WHEN ${running} THEN ${scopedTable}.confirmed_until ELSE excluded.confirmed_until END,
          dirty = CASE WHEN ${running} THEN 1 ELSE 0 END
         RETURNING dirty, confirmed_until`,
          [key, owner, expires, expires, time, workspaceId, addonId],
        ),
      );
      if (!row) return "missing-installation";
      return liveClaim(
        sqlInt(row.dirty, "dirty") === 1 ? "dirty" : "acquired",
        now,
        sqlInt(row.confirmed_until, "confirmed_until"),
      );
    },
    /** Who holds the lease, also after it expired and until another owner takes it. */
    async reconcileOwner({
      workspaceId,
      addonId,
      key,
    }: Pick<ReconcileLeaseInput, "workspaceId" | "addonId" | "key">): Promise<string | undefined> {
      const row = await firstRow(
        db,
        sql(`SELECT owner FROM ${scopedTable} WHERE ${scopedWhere} AND mode = 'reconcile'`, [
          workspaceId,
          addonId,
          key,
        ]),
      );
      return row && sqlText(row.owner, "owner");
    },
    async finishReconcile(
      { workspaceId, addonId, key, owner, leaseMs }: ReconcileLeaseInput,
      finalPass = false,
    ): Promise<"again" | "idle" | "lost"> {
      const time = now();
      const expires = leaseDeadline(key, owner, leaseMs, time);
      const match = `${scopedWhere} AND mode = 'reconcile' AND status = 'running' AND owner = ?`;
      const ids = [workspaceId, addonId, key, owner];
      const finish = finalPass ? "" : "AND dirty = 0";
      const removed = await firstRow(
        db,
        sql(
          `DELETE FROM ${scopedTable} WHERE ${match} AND confirmed_until > ? ${finish}
           RETURNING dirty, confirmed_until`,
          [...ids, time],
        ),
      );
      if (removed) {
        return sqlInt(removed.confirmed_until, "confirmed_until") > now() &&
          sqlInt(removed.dirty, "dirty") === 0
          ? "idle"
          : "lost";
      }
      if (finalPass) return "lost";

      const before = now();
      if (before >= expires) return "lost";
      const dirty = `${match} AND dirty = 1 AND confirmed_until > ?`;
      const row = await firstRow(
        db,
        sql(`SELECT confirmed_until FROM ${scopedTable} WHERE ${dirty}`, [...ids, before]),
      );
      if (!row) return "lost";
      const incumbent = sqlInt(row.confirmed_until, "confirmed_until");
      const checked = now();
      if (checked >= incumbent || checked >= expires) return "lost";
      const guard = `${dirty} AND confirmed_until = ?`;
      const verified = await firstRow(
        db,
        sql(`UPDATE ${scopedTable} SET updated_at = ? WHERE ${guard} RETURNING confirmed_until`, [
          checked,
          ...ids,
          checked,
          incumbent,
        ]),
      );
      const confirmedAt = now();
      if (!verified || confirmedAt >= incumbent || confirmedAt >= expires) return "lost";
      const until = Math.max(incumbent, expires);
      const published = await firstRow(
        db,
        sql(
          `UPDATE ${scopedTable} SET expires_at = ?, confirmed_until = ?, dirty = 0, updated_at = ?
           WHERE ${guard} RETURNING confirmed_until`,
          [until, until, confirmedAt, ...ids, confirmedAt, incumbent],
        ),
      );
      if (!published) return "lost";
      if (now() < until) return "again";
      await db.run(
        sql(`DELETE FROM ${scopedTable} WHERE ${match} AND confirmed_until = ? AND dirty = 0`, [
          ...ids,
          until,
        ]),
      );
      return "lost";
    },
    async clearForInstallation(workspaceId: string, addonId: string): Promise<void> {
      await db.run(
        sql(`DELETE FROM ${scopedTable} WHERE ${installationWhere}`, [workspaceId, addonId]),
      );
    },
  };
}

/**
 * Connect stores to a database on which the SDK migrations have already run.
 * Wrap `installations` with `wrapClockifyInstallationStoreWithEncryption` before saving credentials.
 * Load settings first. Supply the returned generation and revision for each conditional save.
 * `maxCompletedEntries` limits the FIFO of standalone webhook completions.
 * Bind once-only event keys with `reconcileLeases.once(workspaceId, addonId)`.
 * For reconciliation, only the caller that receives `acquired` runs the work. A `dirty` caller
 * can return immediately. The owner runs one more pass when `finishReconcile` returns `again`.
 */
export function createClockifyStores(db: SqlDatabase, options: ClockifyStoreOptions = {}) {
  const { now = Date.now, maxCompletedEntries, completedTtlMs } = options;
  if (
    maxCompletedEntries !== undefined &&
    (!Number.isSafeInteger(maxCompletedEntries) || maxCompletedEntries < 0)
  ) {
    throw new RangeError("maxCompletedEntries must be a nonnegative safe integer.");
  }
  if (completedTtlMs !== undefined) assertDuration(completedTtlMs, "completedTtlMs");
  return {
    db,
    installations: installationStore(db, now),
    settings: settingsStore(db, now),
    webhookLeases: webhookLeaseStore(db, now, options),
    reconcileLeases: scopedLeaseStore(db, now, completedTtlMs),
  };
}

export type ClockifyStores = ReturnType<typeof createClockifyStores>;

export async function initializeClockifyStores(
  db: SqlDatabase,
  options?: ClockifyStoreOptions,
): Promise<ClockifyStores> {
  const stores = createClockifyStores(db, options);
  await migrate(db, {
    namespace: CLOCKIFY_SDK_NAMESPACE,
    migrations: CLOCKIFY_SDK_MIGRATIONS,
    now: options?.now,
  });
  return stores;
}
