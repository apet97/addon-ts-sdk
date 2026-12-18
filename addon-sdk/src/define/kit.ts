import {
  CLOCKIFY_INSTALLATIONS_TABLE_SQL,
  firstRow,
  migrate,
  sql,
  sqlInt,
  sqlOptionalText,
  sqlText,
  type SqlDatabase,
  type SqlMigration,
} from "../stores/sql";
import { AddonDefinitionError, type JsonValue } from "./common";
import { InstallationRemoved } from "./context";

/** One stored value with the revision that a conditional write compares. */
export interface DataItem<T = JsonValue> {
  readonly key: string;
  readonly value: T;
  readonly revision: number;
}

export type DataWrite = { readonly ok: true; readonly revision: number } | { readonly ok: false };

/**
 * JSON storage bound to one verified installation. Every read and write is confined to the
 * workspace and add-on of the request, webhook or job that received it, and the SDK deletes
 * everything in it when the add-on is uninstalled.
 */
export interface WorkspaceData {
  get<T = JsonValue>(collection: string, key: string): Promise<DataItem<T> | undefined>;
  /** Write a value. With `expectedRevision`, write only if the stored revision matches; 0 means the key must not exist. */
  put(
    collection: string,
    key: string,
    value: JsonValue,
    options?: { readonly expectedRevision?: number },
  ): Promise<DataWrite>;
  /** Delete a value, optionally only at `expectedRevision`. Returns whether a value was deleted. */
  delete(
    collection: string,
    key: string,
    options?: { readonly expectedRevision?: number },
  ): Promise<boolean>;
  /** Values in key order. Pass the returned `next` as `after` for the following page. */
  list<T = JsonValue>(
    collection: string,
    options?: { readonly prefix?: string; readonly after?: string; readonly limit?: number },
  ): Promise<{ readonly items: readonly DataItem<T>[]; readonly next?: string }>;
}

export interface JobProgress {
  readonly done: number;
  readonly total?: number;
  readonly message?: string;
  readonly updatedAt: number;
}

export interface WebhookFailure {
  readonly id: string;
  readonly path: string;
  readonly event: string;
  readonly payload: JsonValue;
  readonly attempts: number;
  readonly error: string;
  readonly failedAt: number;
}

export interface InstallMigrationContext {
  readonly workspaceId: string;
  readonly addonId: string;
  readonly storage: WorkspaceData;
  /** The add-on's SQL database, or `undefined` with the memory store. */
  readonly db: SqlDatabase | undefined;
  /** The data version of this installation before this migration. */
  readonly fromVersion: number;
}

/** A per-installation data migration. Each installation runs each version once, in order, at install and at startup. */
export interface InstallMigration {
  readonly version: number;
  readonly description?: string;
  run(ctx: InstallMigrationContext): unknown;
}

export const CLOCKIFY_KIT_NAMESPACE = "clockify-sdk-kit";
export const MAX_DATA_VALUE_BYTES = 1_048_576;
export const MAX_DATA_PAGE = 500;
const collectionPattern = /^[A-Za-z0-9_.:-]{1,128}$/;
const MAX_KEY_LENGTH = 512;

/** The kit's own tables. Uninstall also clears every other table with a workspace_id column. */
const KIT_TABLES = [
  "clockify_addon_data",
  "clockify_addon_job_progress",
  "clockify_addon_versions",
  "clockify_addon_webhook_failures",
] as const;

const installation = `FOREIGN KEY (workspace_id, addon_id)
  REFERENCES clockify_installations(workspace_id, addon_id) ON DELETE CASCADE`;

export const CLOCKIFY_KIT_MIGRATIONS: readonly SqlMigration[] = [
  {
    version: 1,
    description: "Store installation data, data versions, failed webhooks and job progress.",
    statements: [
      CLOCKIFY_INSTALLATIONS_TABLE_SQL,
      `CREATE TABLE IF NOT EXISTS clockify_addon_data (
        workspace_id TEXT NOT NULL,
        addon_id TEXT NOT NULL,
        collection TEXT NOT NULL,
        item_key TEXT NOT NULL,
        value_json TEXT NOT NULL,
        revision BIGINT NOT NULL,
        updated_at BIGINT NOT NULL,
        PRIMARY KEY (workspace_id, addon_id, collection, item_key),
        ${installation}
      )`,
      `CREATE TABLE IF NOT EXISTS clockify_addon_versions (
        workspace_id TEXT NOT NULL,
        addon_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        updated_at BIGINT NOT NULL,
        PRIMARY KEY (workspace_id, addon_id),
        ${installation}
      )`,
      `CREATE TABLE IF NOT EXISTS clockify_addon_webhook_failures (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        addon_id TEXT NOT NULL,
        path TEXT NOT NULL,
        event TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        attempts INTEGER NOT NULL,
        error TEXT NOT NULL,
        failed_at BIGINT NOT NULL,
        ${installation}
      )`,
      `CREATE TABLE IF NOT EXISTS clockify_addon_job_progress (
        subject_id TEXT NOT NULL,
        generation TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        addon_id TEXT NOT NULL,
        done BIGINT NOT NULL,
        total BIGINT,
        message TEXT,
        updated_at BIGINT NOT NULL,
        PRIMARY KEY (subject_id),
        ${installation}
      )`,
    ],
  },
];

function checkPart(collection: string, key?: string) {
  if (typeof collection !== "string" || !collectionPattern.test(collection))
    throw new TypeError("Name a collection with 1 to 128 letters, digits, _ . : or -.");
  if (key !== undefined && (typeof key !== "string" || !key || key.length > MAX_KEY_LENGTH))
    throw new TypeError(`Use a key of 1 to ${MAX_KEY_LENGTH} characters.`);
}

function checkRevision(revision: number | undefined) {
  if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 0))
    throw new TypeError("expectedRevision must be a non-negative integer.");
}

function encode(value: JsonValue) {
  const text = JSON.stringify(value) as string | undefined;
  if (text === undefined) throw new TypeError("Store a JSON value.");
  if (new TextEncoder().encode(text).byteLength > MAX_DATA_VALUE_BYTES)
    throw new RangeError(`A stored value must be at most ${MAX_DATA_VALUE_BYTES} bytes of JSON.`);
  return text;
}

function pageSize(limit = 100) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_DATA_PAGE)
    throw new RangeError(`limit must be an integer from 1 to ${MAX_DATA_PAGE}.`);
  return limit;
}

type Identity = readonly [workspaceId: string, addonId: string];

/** The kit's storage beside the installation stores, for SQL or memory. */
export interface Kit {
  data(workspaceId: string, addonId: string): WorkspaceData;
  dataVersion(workspaceId: string, addonId: string): Promise<number>;
  /** Move the version only from `from`. Returns false when another process moved it. */
  setDataVersion(workspaceId: string, addonId: string, from: number, to: number): Promise<boolean>;
  recordFailure(
    workspaceId: string,
    addonId: string,
    failure: Omit<WebhookFailure, "id" | "failedAt" | "attempts">,
  ): Promise<void>;
  failures(workspaceId: string, addonId: string): Promise<WebhookFailure[]>;
  retried(
    workspaceId: string,
    addonId: string,
    id: string,
    outcome: "done" | string,
  ): Promise<void>;
  setProgress(
    workspaceId: string,
    addonId: string,
    subject: { id: string; generation: string },
    progress: Omit<JobProgress, "updatedAt">,
  ): Promise<void>;
  progress(
    workspaceId: string,
    addonId: string,
    subject: { id: string; generation: string },
  ): Promise<JobProgress | undefined>;
  /** Delete everything this installation stored. */
  purge(workspaceId: string, addonId: string): Promise<number>;
  /** Rows that still name this installation, by table. Empty after a clean uninstall. */
  residual(workspaceId: string, addonId: string): Promise<Record<string, number>>;
  installations(): Promise<Identity[]>;
}

export async function openKit(
  db: SqlDatabase | undefined,
  now: () => number,
  exists: (workspaceId: string, addonId: string) => Promise<boolean>,
): Promise<Kit> {
  if (!db) return memoryKit(now, exists);
  await migrate(db, {
    namespace: CLOCKIFY_KIT_NAMESPACE,
    migrations: CLOCKIFY_KIT_MIGRATIONS,
    now,
  });
  return sqlKit(db, now);
}

function memoryKit(
  now: () => number,
  exists: (workspaceId: string, addonId: string) => Promise<boolean>,
): Kit {
  type Slot = {
    data: Map<string, Map<string, { text: string; revision: number }>>;
    version: number;
    failures: Map<string, WebhookFailure>;
    progress: Map<string, JobProgress & { generation: string }>;
  };
  const slots = new Map<string, Slot>();
  const id = (w: string, a: string) => JSON.stringify([w, a]);
  async function slot(w: string, a: string, write = false) {
    const current = slots.get(id(w, a));
    if (current) {
      if (write && !(await exists(w, a))) {
        slots.delete(id(w, a));
        throw new InstallationRemoved("The installation is no longer available.");
      }
      return current;
    }
    if (!(await exists(w, a))) {
      if (write) throw new InstallationRemoved("The installation is no longer available.");
      return undefined;
    }
    const created: Slot = { data: new Map(), version: 0, failures: new Map(), progress: new Map() };
    slots.set(id(w, a), created);
    return created;
  }
  function data(w: string, a: string): WorkspaceData {
    return {
      async get<T>(collection: string, key: string) {
        checkPart(collection, key);
        const item = (await slot(w, a))?.data.get(collection)?.get(key);
        return item && { key, value: JSON.parse(item.text) as T, revision: item.revision };
      },
      async put(collection, key, value, options = {}) {
        checkPart(collection, key);
        checkRevision(options.expectedRevision);
        const text = encode(value);
        const current = await slot(w, a, true);
        const items = current!.data.get(collection) ?? new Map();
        const existing = items.get(key);
        const expected = options.expectedRevision;
        if (expected !== undefined && (existing?.revision ?? 0) !== expected) return { ok: false };
        const revision = (existing?.revision ?? 0) + 1;
        items.set(key, { text, revision });
        current!.data.set(collection, items);
        return { ok: true, revision };
      },
      async delete(collection, key, options = {}) {
        checkPart(collection, key);
        checkRevision(options.expectedRevision);
        const items = (await slot(w, a))?.data.get(collection);
        const existing = items?.get(key);
        if (!existing) return false;
        if (
          options.expectedRevision !== undefined &&
          existing.revision !== options.expectedRevision
        )
          return false;
        items!.delete(key);
        return true;
      },
      async list<T>(
        collection: string,
        options: { prefix?: string; after?: string; limit?: number } = {},
      ) {
        checkPart(collection);
        const limit = pageSize(options.limit);
        const items = [...((await slot(w, a))?.data.get(collection) ?? new Map()).entries()]
          .filter(
            ([key]) =>
              (options.prefix === undefined || key.startsWith(options.prefix)) &&
              (options.after === undefined || key > options.after),
          )
          .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));
        const page = items.slice(0, limit).map(([key, item]) => ({
          key,
          value: JSON.parse(item.text) as T,
          revision: item.revision,
        }));
        return items.length > limit ? { items: page, next: page.at(-1)!.key } : { items: page };
      },
    };
  }
  return {
    data,
    async dataVersion(w, a) {
      return (await slot(w, a))?.version ?? 0;
    },
    async setDataVersion(w, a, from, to) {
      const current = await slot(w, a, true);
      if (current!.version !== from) return false;
      current!.version = to;
      return true;
    },
    async recordFailure(w, a, failure) {
      const current = await slot(w, a);
      if (!current) return;
      const record = { ...failure, id: crypto.randomUUID(), attempts: 1, failedAt: now() };
      current.failures.set(record.id, record);
    },
    async failures(w, a) {
      return [...((await slot(w, a))?.failures.values() ?? [])];
    },
    async retried(w, a, failureId, outcome) {
      const failures = (await slot(w, a))?.failures;
      const record = failures?.get(failureId);
      if (!record) return;
      if (outcome === "done") failures!.delete(failureId);
      else
        failures!.set(failureId, {
          ...record,
          attempts: record.attempts + 1,
          error: outcome,
          failedAt: now(),
        });
    },
    async setProgress(w, a, subject, progress) {
      const current = await slot(w, a, true);
      current!.progress.set(subject.id, {
        ...progress,
        generation: subject.generation,
        updatedAt: now(),
      });
    },
    async progress(w, a, subject) {
      const found = (await slot(w, a))?.progress.get(subject.id);
      if (!found || found.generation !== subject.generation) return;
      const { generation: _, ...progress } = found;
      return progress;
    },
    async purge(w, a) {
      const current = slots.get(id(w, a));
      slots.delete(id(w, a));
      if (!current) return 0;
      let rows = current.failures.size + current.progress.size;
      for (const items of current.data.values()) rows += items.size;
      return rows;
    },
    async residual(w, a) {
      const current = slots.get(id(w, a));
      const counts: Record<string, number> = {};
      if (!current) return counts;
      let data = 0;
      for (const items of current.data.values()) data += items.size;
      if (data) counts.data = data;
      if (current.failures.size) counts.webhookFailures = current.failures.size;
      if (current.progress.size) counts.jobProgress = current.progress.size;
      return counts;
    },
    async installations() {
      return [...slots.keys()].map((key) => JSON.parse(key) as [string, string]);
    },
  };
}

const exists = `EXISTS (SELECT 1 FROM clockify_installations i WHERE i.workspace_id = ? AND i.addon_id = ?)`;

function sqlKit(db: SqlDatabase, now: () => number): Kit {
  const where = "workspace_id = ? AND addon_id = ?";
  async function present(w: string, a: string) {
    return !!(await firstRow(
      db,
      sql("SELECT 1 AS present FROM clockify_installations WHERE " + where, [w, a]),
    ));
  }
  async function require(w: string, a: string) {
    if (!(await present(w, a)))
      throw new InstallationRemoved("The installation is no longer available.");
  }
  type Table = { readonly name: string; readonly addon: boolean };
  let tables: Promise<Table[]> | undefined;
  /** Every table with a workspace_id column. One database serves one add-on, so a table without addon_id is keyed by workspace alone. */
  function installationTables() {
    return (tables ??= (async () => {
      const rows =
        db.dialect === "postgres"
          ? await db.run(
              sql(`SELECT c.table_name AS name, EXISTS (SELECT 1 FROM information_schema.columns a
                  WHERE a.table_schema = c.table_schema AND a.table_name = c.table_name
                  AND a.column_name = 'addon_id') AS addon
                FROM information_schema.columns c
                WHERE c.table_schema = current_schema() AND c.column_name = 'workspace_id'`),
            )
          : await db.run(
              sql(`SELECT m.name AS name,
                  EXISTS (SELECT 1 FROM pragma_table_info(m.name) p WHERE p.name = 'addon_id') AS addon
                FROM sqlite_master m WHERE m.type = 'table'
                AND EXISTS (SELECT 1 FROM pragma_table_info(m.name) p WHERE p.name = 'workspace_id')`),
            );
      return rows
        .map((row) => ({
          name: sqlText(row.name, "name"),
          addon: row.addon === true || row.addon === 1 || row.addon === 1n || row.addon === "1",
        }))
        .filter(({ name }) => /^[a-z][a-z0-9_]*$/.test(name) && name !== "clockify_installations")
        .sort((x, y) => (x.name < y.name ? -1 : 1));
    })().catch(() => KIT_TABLES.map((name) => ({ name, addon: true }))));
  }
  const scoped = (table: Table) => (table.addon ? where : "workspace_id = ?");
  const params = (table: Table, w: string, a: string) => (table.addon ? [w, a] : [w]);
  function data(w: string, a: string): WorkspaceData {
    const scope = [w, a];
    return {
      async get<T>(collection: string, key: string) {
        checkPart(collection, key);
        const row = await firstRow(
          db,
          sql(
            `SELECT value_json, revision FROM clockify_addon_data WHERE ${where} AND collection = ? AND item_key = ?`,
            [...scope, collection, key],
          ),
        );
        return (
          row && {
            key,
            value: JSON.parse(sqlText(row.value_json, "value_json")) as T,
            revision: sqlInt(row.revision, "revision"),
          }
        );
      },
      async put(collection, key, value, options = {}) {
        checkPart(collection, key);
        const expected = options.expectedRevision;
        checkRevision(expected);
        const text = encode(value);
        const insert = `INSERT INTO clockify_addon_data
            (workspace_id, addon_id, collection, item_key, value_json, revision, updated_at)
          SELECT ?, ?, ?, ?, ?, 1, ? WHERE ${exists}
          ON CONFLICT (workspace_id, addon_id, collection, item_key) DO`;
        const params = [...scope, collection, key, text, now(), ...scope];
        const rows = await db.run(
          expected === 0
            ? sql(`${insert} NOTHING RETURNING revision`, params)
            : sql(
                `${insert} UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at,
                  revision = clockify_addon_data.revision + 1
                ${expected === undefined ? "" : "WHERE clockify_addon_data.revision = ?"} RETURNING revision`,
                expected === undefined ? params : [...params, expected],
              ),
        );
        if (rows.length) return { ok: true, revision: sqlInt(rows[0].revision, "revision") };
        await require(w, a);
        return { ok: false };
      },
      async delete(collection, key, options = {}) {
        checkPart(collection, key);
        checkRevision(options.expectedRevision);
        const conditional = options.expectedRevision !== undefined;
        const rows = await db.run(
          sql(
            `DELETE FROM clockify_addon_data WHERE ${where} AND collection = ? AND item_key = ?${
              conditional ? " AND revision = ?" : ""
            } RETURNING item_key`,
            [...scope, collection, key, ...(conditional ? [options.expectedRevision!] : [])],
          ),
        );
        return rows.length > 0;
      },
      async list<T>(
        collection: string,
        options: { prefix?: string; after?: string; limit?: number } = {},
      ) {
        checkPart(collection);
        const limit = pageSize(options.limit);
        const { prefix, after } = options;
        if (prefix !== undefined && typeof prefix !== "string")
          throw new TypeError("Use a text prefix.");
        if (after !== undefined && typeof after !== "string")
          throw new TypeError("Use a text cursor.");
        const rows = await db.run(
          sql(
            `SELECT item_key, value_json, revision FROM clockify_addon_data
             WHERE ${where} AND collection = ?${after === undefined ? "" : " AND item_key > ?"}${
               prefix ? " AND substr(item_key, 1, length(?)) = ?" : ""
             } ORDER BY item_key LIMIT ?`,
            [
              ...scope,
              collection,
              ...(after === undefined ? [] : [after]),
              ...(prefix ? [prefix, prefix] : []),
              limit + 1,
            ],
          ),
        );
        const items = rows.slice(0, limit).map((row) => ({
          key: sqlText(row.item_key, "item_key"),
          value: JSON.parse(sqlText(row.value_json, "value_json")) as T,
          revision: sqlInt(row.revision, "revision"),
        }));
        return rows.length > limit ? { items, next: items.at(-1)!.key } : { items };
      },
    };
  }
  return {
    data,
    async dataVersion(w, a) {
      const row = await firstRow(
        db,
        sql("SELECT version FROM clockify_addon_versions WHERE " + where, [w, a]),
      );
      return row ? sqlInt(row.version, "version") : 0;
    },
    async setDataVersion(w, a, from, to) {
      const rows = await db.run(
        from === 0
          ? sql(
              `INSERT INTO clockify_addon_versions (workspace_id, addon_id, version, updated_at)
               SELECT ?, ?, ?, ? WHERE ${exists}
               ON CONFLICT (workspace_id, addon_id) DO UPDATE SET version = excluded.version,
                 updated_at = excluded.updated_at WHERE clockify_addon_versions.version = 0
               RETURNING version`,
              [w, a, to, now(), w, a],
            )
          : sql(
              `UPDATE clockify_addon_versions SET version = ?, updated_at = ? WHERE ${where} AND version = ? RETURNING version`,
              [to, now(), w, a, from],
            ),
      );
      if (rows.length) return true;
      await require(w, a);
      return false;
    },
    async recordFailure(w, a, { path, event, payload, error }) {
      await db.run(
        sql(
          `INSERT INTO clockify_addon_webhook_failures
            (id, workspace_id, addon_id, path, event, payload_json, attempts, error, failed_at)
           SELECT ?, ?, ?, ?, ?, ?, 1, ?, ? WHERE ${exists}`,
          [crypto.randomUUID(), w, a, path, event, JSON.stringify(payload), error, now(), w, a],
        ),
      );
    },
    async failures(w, a) {
      const rows = await db.run(
        sql(
          `SELECT id, path, event, payload_json, attempts, error, failed_at
           FROM clockify_addon_webhook_failures WHERE ${where} ORDER BY failed_at, id`,
          [w, a],
        ),
      );
      return rows.map((row) => ({
        id: sqlText(row.id, "id"),
        path: sqlText(row.path, "path"),
        event: sqlText(row.event, "event"),
        payload: JSON.parse(sqlText(row.payload_json, "payload_json")) as JsonValue,
        attempts: sqlInt(row.attempts, "attempts"),
        error: sqlText(row.error, "error"),
        failedAt: sqlInt(row.failed_at, "failed_at"),
      }));
    },
    async retried(w, a, failureId, outcome) {
      await db.run(
        outcome === "done"
          ? sql(`DELETE FROM clockify_addon_webhook_failures WHERE id = ? AND ${where}`, [
              failureId,
              w,
              a,
            ])
          : sql(
              `UPDATE clockify_addon_webhook_failures SET attempts = attempts + 1, error = ?, failed_at = ?
               WHERE id = ? AND ${where}`,
              [outcome, now(), failureId, w, a],
            ),
      );
    },
    async setProgress(w, a, subject, { done, total, message }) {
      const rows = await db.run(
        sql(
          `INSERT INTO clockify_addon_job_progress
            (subject_id, generation, workspace_id, addon_id, done, total, message, updated_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE ${exists}
           ON CONFLICT (subject_id) DO UPDATE SET generation = excluded.generation, done = excluded.done,
             total = excluded.total, message = excluded.message, updated_at = excluded.updated_at
           RETURNING subject_id`,
          [subject.id, subject.generation, w, a, done, total ?? null, message ?? null, now(), w, a],
        ),
      );
      if (!rows.length) await require(w, a);
    },
    async progress(w, a, subject) {
      const row = await firstRow(
        db,
        sql(
          `SELECT done, total, message, updated_at FROM clockify_addon_job_progress
           WHERE subject_id = ? AND generation = ? AND ${where}`,
          [subject.id, subject.generation, w, a],
        ),
      );
      if (!row) return;
      const total = row.total === null ? undefined : sqlInt(row.total, "total");
      const message = sqlOptionalText(row.message, "message");
      return {
        done: sqlInt(row.done, "done"),
        ...(total !== undefined && { total }),
        ...(message !== undefined && { message }),
        updatedAt: sqlInt(row.updated_at, "updated_at"),
      };
    },
    async purge(w, a) {
      tables = undefined;
      const found = await installationTables();
      const results = await db.atomic(
        found.map((table) =>
          sql(
            `DELETE FROM ${table.name} WHERE ${scoped(table)} RETURNING 1 AS removed`,
            params(table, w, a),
          ),
        ),
      );
      return results.reduce((sum, rows) => sum + rows.length, 0);
    },
    async residual(w, a) {
      tables = undefined;
      const found = [
        { name: "clockify_installations", addon: true },
        ...(await installationTables()),
      ];
      const counts: Record<string, number> = {};
      for (const table of found) {
        const row = await firstRow(
          db,
          sql(
            `SELECT COUNT(*) AS n FROM ${table.name} WHERE ${scoped(table)}`,
            params(table, w, a),
          ),
        );
        const n = row ? sqlInt(row.n, "n") : 0;
        if (n) counts[table.name] = n;
      }
      return counts;
    },
    async installations() {
      const rows = await db.run(
        sql(
          "SELECT workspace_id, addon_id FROM clockify_installations ORDER BY workspace_id, addon_id",
        ),
      );
      return rows.map(
        (row) =>
          [sqlText(row.workspace_id, "workspace_id"), sqlText(row.addon_id, "addon_id")] as const,
      );
    },
  };
}

export function checkInstallMigrations(migrations: readonly InstallMigration[] | undefined) {
  if (migrations === undefined) return;
  if (!Array.isArray(migrations))
    throw new AddonDefinitionError("installMigrations must be an array.");
  let previous = 0;
  for (const migration of migrations) {
    if (
      !migration ||
      typeof migration.run !== "function" ||
      !Number.isSafeInteger(migration.version) ||
      migration.version <= previous
    )
      throw new AddonDefinitionError(
        "Give each install migration a run function and a positive version, in increasing order.",
      );
    previous = migration.version;
  }
}

/** Run the pending install migrations of one installation in order. Returns the versions applied. */
export async function upgradeInstallation(
  kit: Kit,
  migrations: readonly InstallMigration[] | undefined,
  db: SqlDatabase | undefined,
  workspaceId: string,
  addonId: string,
  report: (version: number, outcome: "applied" | "failed") => void = () => undefined,
): Promise<number[]> {
  const applied: number[] = [];
  if (!migrations?.length) return applied;
  let current = await kit.dataVersion(workspaceId, addonId);
  for (const migration of migrations) {
    if (migration.version <= current) continue;
    try {
      await migration.run({
        workspaceId,
        addonId,
        db,
        storage: kit.data(workspaceId, addonId),
        fromVersion: current,
      });
    } catch (error) {
      report(migration.version, "failed");
      throw error;
    }
    if (!(await kit.setDataVersion(workspaceId, addonId, current, migration.version))) {
      current = await kit.dataVersion(workspaceId, addonId);
      continue;
    }
    current = migration.version;
    applied.push(migration.version);
    report(migration.version, "applied");
  }
  return applied;
}
