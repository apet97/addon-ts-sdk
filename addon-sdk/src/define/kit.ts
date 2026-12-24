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
  type SqlStatement,
} from "../stores/sql";
import { AddonDefinitionError, type JsonOf, type JsonValue } from "./common";
import { InstallationRemoved } from "./context";
import { DELIVERIES_TABLE_SQL } from "./deliver";
import { KIT_COLLECTIONS } from "./kit-collections";
import { REQUEST_BUDGET_TABLE_SQL } from "./shared-budget";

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
  put<T>(
    collection: string,
    key: string,
    value: JsonValue | (T & JsonOf<T>),
    options?: { readonly expectedRevision?: number },
  ): Promise<DataWrite>;
  /** Delete a value, optionally only at `expectedRevision`. Returns whether a value was deleted. */
  delete(
    collection: string,
    key: string,
    options?: { readonly expectedRevision?: number },
  ): Promise<boolean>;
  /**
   * One page of values in key order: `limit` is 1 to 500 (default 100), and a larger value throws.
   * When the result has `next`, more values follow: pass it as `after` to read the next page.
   */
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

/** A delivery that the add-on did not handle yet, whether Clockify still sends it again or not. */
export interface WebhookFailure {
  readonly id: string;
  readonly path: string;
  readonly event: string;
  readonly payload: JsonValue;
  /** The attempts that failed, those of `replayWebhooks` included. */
  readonly attempts: number;
  /** The error of the last attempt. */
  readonly error: string;
  /** When the first attempt that failed arrived. The payload is as old. */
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

/**
 * A per-installation data migration. Each installation runs each version once, in order, at install and at startup. When
 * several processes start together, one runs it and the others wait. A version whose process ends midway runs again.
 */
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
  "clockify_addon_deliveries",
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
  {
    version: 2,
    description:
      "Key job progress by installation and subject generation, so neither another installation nor a stale run can overwrite it.",
    statements: [
      "ALTER TABLE clockify_addon_job_progress RENAME TO clockify_addon_job_progress_v1",
      `CREATE TABLE clockify_addon_job_progress (
        subject_id TEXT NOT NULL,
        generation TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        addon_id TEXT NOT NULL,
        done BIGINT NOT NULL,
        total BIGINT,
        message TEXT,
        updated_at BIGINT NOT NULL,
        PRIMARY KEY (workspace_id, addon_id, subject_id, generation),
        ${installation}
      )`,
      `INSERT INTO clockify_addon_job_progress
        SELECT subject_id, generation, workspace_id, addon_id, done, total, message, updated_at
        FROM clockify_addon_job_progress_v1`,
      "DROP TABLE clockify_addon_job_progress_v1",
    ],
  },
  {
    version: 3,
    description:
      "Share each workspace's Clockify request budget across processes. Uninstall clears its row with the other workspace_id tables.",
    statements: [REQUEST_BUDGET_TABLE_SQL],
  },
  {
    version: 4,
    description:
      "Keep each message to an address outside Clockify until it is delivered or refused.",
    statements: [DELIVERIES_TABLE_SQL],
  },
];

function checkPart(collection: string, key?: string) {
  if (typeof collection !== "string" || !collectionPattern.test(collection))
    throw new TypeError("Name a collection with 1 to 128 letters, digits, _ . : or -.");
  checkKey(collection, key);
}

function checkKey(_collection: string, key?: string) {
  if (key !== undefined && (typeof key !== "string" || !key || key.length > MAX_KEY_LENGTH))
    throw new TypeError(`Use a key of 1 to ${MAX_KEY_LENGTH} characters.`);
}

function checkRevision(revision: number | undefined) {
  if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 0))
    throw new TypeError("expectedRevision must be a non-negative integer.");
}

function encode(value: unknown) {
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

/**
 * Bound to an installation generation, a write lands only while that generation is installed. A
 * request, webhook or job binds its storage when it starts; if the add-on is uninstalled and
 * installed again before it writes, the write is refused with `InstallationRemoved`, so the new
 * installation never sees it. An empty generation matches no installation.
 */
type Generation = string | undefined;

/** The kit's storage beside the installation stores, for SQL or memory. */
export interface Kit {
  /** With `generation`, every write and delete is refused once that installation generation is gone. */
  data(workspaceId: string, addonId: string, generation?: string): WorkspaceData;
  /** The same for the kit's own collections, `KIT_COLLECTIONS`. `data` refuses their names. */
  own(workspaceId: string, addonId: string, generation?: string): WorkspaceData;
  dataVersion(workspaceId: string, addonId: string): Promise<number>;
  /** Move the version only from `from`. Returns false when another process moved it. */
  setDataVersion(workspaceId: string, addonId: string, from: number, to: number): Promise<boolean>;
  /**
   * Keep a delivery that failed. A failure with the same ID counts one more attempt and keeps its `failedAt`. It also
   * forgets the old failures of every installation.
   */
  recordFailure(
    workspaceId: string,
    addonId: string,
    failure: Omit<WebhookFailure, "attempts">,
    generation?: string,
  ): Promise<void>;
  failures(workspaceId: string, addonId: string): Promise<WebhookFailure[]>;
  /** `failedAt` of the kept failure with this ID, or undefined without one. */
  failedAt(workspaceId: string, addonId: string, id: string): Promise<number | undefined>;
  /** Forget a failure, because a later attempt succeeded. */
  settleFailure(workspaceId: string, addonId: string, id: string): Promise<void>;
  /** Forget the failures of every installation that are older than 30 days. They hold the content of the webhook. */
  forgetOldFailures(): Promise<void>;
  /**
   * Store how far a run has come. `owned` is a query that gives a row while the run owns its job: for a run that lost
   * its job, it stores nothing and answers false.
   */
  setProgress(
    workspaceId: string,
    addonId: string,
    subject: { id: string; generation: string },
    progress: Omit<JobProgress, "updatedAt">,
    generation?: string,
    owned?: SqlStatement,
  ): Promise<boolean>;
  progress(
    workspaceId: string,
    addonId: string,
    subject: { id: string; generation: string },
  ): Promise<JobProgress | undefined>;
  /** Delete everything this installation stored, child tables before the tables they reference. */
  purge(workspaceId: string, addonId: string): Promise<number>;
  /** Delete the rows of installations that no longer exist, left by a purge that failed. Pass an installation to sweep only its rows. */
  sweep(workspaceId?: string, addonId?: string): Promise<number>;
  /**
   * Rows that still hold this workspace's ID in any column of any table, by table, read from the
   * database's catalogue. Empty after a clean uninstall.
   */
  residual(workspaceId: string, addonId: string): Promise<Record<string, number>>;
  installations(): Promise<Identity[]>;
}

/** How long a failed webhook stays. Clockify documents that its own last repeat comes after 72 hours. */
const FAILURE_KEPT_MS = 30 * 86_400_000;

const bound = new WeakMap<WorkspaceData, string>();

/** The installation generation a `kit.data` handle was bound to, if any. */
export function boundGeneration(storage: WorkspaceData): string | undefined {
  return bound.get(storage);
}

/** Refuse a write from a request bound to an installation generation that is gone, and report it. */
function refusal(report: ((error: InstallationRemoved) => void) | undefined) {
  return () => {
    const error = new InstallationRemoved(
      "The installation this request was bound to was removed or reinstalled; its write was refused.",
    );
    report?.(error);
    return error;
  };
}

/**
 * `exists` answers whether the installation is present, and with a generation, whether that
 * generation is the installed one. `refused` hears every write refused because its generation is gone.
 */
export async function openKit(
  db: SqlDatabase | undefined,
  now: () => number,
  exists: (workspaceId: string, addonId: string, generation?: string) => Promise<boolean>,
  refused?: (error: InstallationRemoved) => void,
): Promise<Kit> {
  if (!db) return memoryKit(now, exists, refusal(refused));
  await migrate(db, {
    namespace: CLOCKIFY_KIT_NAMESPACE,
    migrations: CLOCKIFY_KIT_MIGRATIONS,
    now,
  });
  return sqlKit(db, now, refusal(refused));
}

function memoryKit(
  now: () => number,
  exists: (workspaceId: string, addonId: string, generation?: string) => Promise<boolean>,
  refuse: () => InstallationRemoved,
): Kit {
  type Slot = {
    data: Map<string, Map<string, { text: string; revision: number }>>;
    version: number;
    failures: Map<string, WebhookFailure>;
    progress: Map<string, JobProgress & { generation: string }>;
  };
  const slots = new Map<string, Slot>();
  const id = (w: string, a: string) => JSON.stringify([w, a]);
  /**
   * The bound generation is checked last, after every other await, so the caller's write follows it
   * with no await in between and an uninstall and a reinstall cannot slip between check and write.
   */
  async function slot(w: string, a: string, write = false, generation?: Generation) {
    let found: Slot | undefined;
    try {
      found = await lookup(w, a, write);
    } catch (error) {
      // A bound request whose installation is gone is refused and reported, as the SQL kit does.
      if (generation !== undefined && error instanceof InstallationRemoved) throw refuse();
      throw error;
    }
    if (generation !== undefined && !(await exists(w, a, generation))) throw refuse();
    return found;
  }
  async function lookup(w: string, a: string, write: boolean) {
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
  function data(w: string, a: string, generation?: Generation, check = checkPart): WorkspaceData {
    const handle: WorkspaceData = {
      async get<T>(collection: string, key: string) {
        check(collection, key);
        const item = (await slot(w, a))?.data.get(collection)?.get(key);
        return item && { key, value: JSON.parse(item.text) as T, revision: item.revision };
      },
      async put(collection, key, value, options = {}) {
        check(collection, key);
        checkRevision(options.expectedRevision);
        const text = encode(value);
        const current = await slot(w, a, true, generation);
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
        check(collection, key);
        checkRevision(options.expectedRevision);
        const items = (await slot(w, a, false, generation))?.data.get(collection);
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
        check(collection);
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
    if (generation !== undefined) bound.set(handle, generation);
    return handle;
  }
  function forget() {
    for (const { failures } of slots.values())
      for (const [failureId, { failedAt }] of failures)
        if (failedAt < now() - FAILURE_KEPT_MS) failures.delete(failureId);
  }
  return {
    data,
    own: (w, a, generation) => data(w, a, generation, checkKey),
    async dataVersion(w, a) {
      return (await slot(w, a))?.version ?? 0;
    },
    async setDataVersion(w, a, from, to) {
      const current = await slot(w, a, true);
      if (current!.version !== from) return false;
      current!.version = to;
      return true;
    },
    async recordFailure(w, a, failure, generation) {
      const failures = (await slot(w, a, false, generation))?.failures;
      const { attempts = 0, failedAt = failure.failedAt } = failures?.get(failure.id) ?? {};
      failures?.set(failure.id, { ...failure, attempts: attempts + 1, failedAt });
      forget();
    },
    async failures(w, a) {
      return [...((await slot(w, a))?.failures.values() ?? [])];
    },
    async failedAt(w, a, failureId) {
      return (await slot(w, a))?.failures.get(failureId)?.failedAt;
    },
    async settleFailure(w, a, failureId) {
      (await slot(w, a))?.failures.delete(failureId);
    },
    async forgetOldFailures() {
      forget();
    },
    async setProgress(w, a, subject, progress, generation) {
      const current = await slot(w, a, true, generation);
      // One entry per generation: a stale worker of an older generation cannot overwrite the current one.
      current!.progress.set(JSON.stringify([subject.id, subject.generation]), {
        ...progress,
        generation: subject.generation,
        updatedAt: now(),
      });
      return true;
    },
    async progress(w, a, subject) {
      const found = (await slot(w, a))?.progress.get(
        JSON.stringify([subject.id, subject.generation]),
      );
      if (!found) return;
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
    async sweep(only, onlyAddon) {
      let rows = 0;
      for (const [key, current] of slots) {
        const [w, a] = JSON.parse(key) as [string, string];
        if ((only !== undefined && (w !== only || a !== onlyAddon)) || (await exists(w, a)))
          continue;
        slots.delete(key);
        rows += current.failures.size + current.progress.size;
        for (const items of current.data.values()) rows += items.size;
      }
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
const existsAt = `EXISTS (SELECT 1 FROM clockify_installations i WHERE i.workspace_id = ? AND i.addon_id = ? AND i.generation = ?)`;

/** The installation predicate and its parameters, bound to a generation when one is given. */
function installed(w: string, a: string, generation: Generation) {
  return generation === undefined
    ? { exists, params: [w, a] }
    : { exists: existsAt, params: [w, a, generation] };
}

/** A table of the database, its columns and the tables its foreign keys reference. */
type Table = {
  readonly name: string;
  readonly columns: readonly string[];
  readonly parents: readonly string[];
  /** A virtual table of SQLite, such as a full-text index. It refuses `RETURNING`. */
  readonly virtual: boolean;
};

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** Every table of the database with its columns and foreign-key parents, from the database's own catalogue. */
async function catalogue(db: SqlDatabase): Promise<Table[]> {
  // pg_catalog rather than information_schema: the views check privileges on every table of the
  // database and are slow where many schemas exist.
  const [listColumns, listKeys] =
    db.dialect === "postgres"
      ? [
          `SELECT c.relname AS name, a.attname AS col, 0 AS virtual FROM pg_class c
            JOIN pg_attribute a ON a.attrelid = c.oid
            WHERE c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
              AND c.relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = current_schema())
            ORDER BY c.relname, a.attnum`,
          `SELECT c.relname AS name, p.relname AS parent FROM pg_constraint k
            JOIN pg_class c ON c.oid = k.conrelid JOIN pg_class p ON p.oid = k.confrelid
            WHERE k.contype = 'f'
              AND c.relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = current_schema())`,
        ]
      : [
          `SELECT m.name AS name, p.name AS col, m.sql LIKE 'CREATE VIRTUAL TABLE%' AS virtual
            FROM sqlite_master m JOIN pragma_table_info(m.name) p
            WHERE m.type = 'table' AND substr(m.name, 1, 7) <> 'sqlite_' AND substr(m.name, 1, 4) <> '_cf_'
            ORDER BY m.name, p.cid`,
          `SELECT m.name AS name, f."table" AS parent
            FROM sqlite_master m JOIN pragma_foreign_key_list(m.name) f
            WHERE m.type = 'table' AND substr(m.name, 1, 7) <> 'sqlite_' AND substr(m.name, 1, 4) <> '_cf_'`,
        ];
  const columns = await db.run(sql(listColumns));
  const keys = await db.run(sql(listKeys));
  const tables = new Map<string, { columns: string[]; parents: string[]; virtual: boolean }>();
  for (const row of columns) {
    const name = sqlText(row.name, "name");
    let found = tables.get(name);
    if (!found)
      tables.set(
        name,
        (found = { columns: [], parents: [], virtual: sqlInt(row.virtual, "virtual") === 1 }),
      );
    found.columns.push(sqlText(row.col, "col"));
  }
  for (const row of keys)
    tables
      .get(sqlText(row.name, "name"))
      ?.parents.push(sqlText(row.parent, "parent").toLowerCase());
  return [...tables]
    .map(([name, table]) => ({ name, ...table }))
    .sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));
}

/** Order tables so that each comes before every table its foreign keys reference. A cycle keeps name order. */
function childrenFirst(tables: readonly Table[]): Table[] {
  const left = [...tables];
  const ordered: Table[] = [];
  while (left.length) {
    const referenced = (table: Table) =>
      left.some((other) => other !== table && other.parents.includes(table.name.toLowerCase()));
    const index = Math.max(
      0,
      left.findIndex((table) => !referenced(table)),
    );
    ordered.push(...left.splice(index, 1));
  }
  return ordered;
}

function sqlKit(db: SqlDatabase, now: () => number, refuse: () => InstallationRemoved): Kit {
  const where = "workspace_id = ? AND addon_id = ?";
  async function present(w: string, a: string, generation?: Generation) {
    return !!(await firstRow(
      db,
      sql(
        "SELECT 1 AS present FROM clockify_installations WHERE " +
          where +
          (generation === undefined ? "" : " AND generation = ?"),
        generation === undefined ? [w, a] : [w, a, generation],
      ),
    ));
  }
  async function require(w: string, a: string, generation?: Generation) {
    if (await present(w, a, generation)) return;
    if (generation !== undefined) throw refuse();
    throw new InstallationRemoved("The installation is no longer available.");
  }
  /** Every table of the database with a workspace_id column, without the installations, children first. */
  async function installationTables(): Promise<Table[]> {
    let found: Table[];
    try {
      found = await catalogue(db);
    } catch {
      return KIT_TABLES.map((name) => ({
        name,
        columns: ["workspace_id", "addon_id"],
        parents: [],
        virtual: false,
      }));
    }
    return childrenFirst(
      found.filter(
        ({ name, columns }) =>
          name !== "clockify_installations" && columns.includes("workspace_id"),
      ),
    );
  }
  const oldFailures = () =>
    sql("DELETE FROM clockify_addon_webhook_failures WHERE failed_at < ?", [
      now() - FAILURE_KEPT_MS,
    ]);
  const addonScoped = (table: Table) => table.columns.includes("addon_id");
  const scoped = (table: Table) => (addonScoped(table) ? where : "workspace_id = ?");
  const params = (table: Table, w: string, a: string) => (addonScoped(table) ? [w, a] : [w]);
  /** Delete the rows that meet the condition. Its statements give one row for each deleted one. */
  function deletion({ name, virtual }: Table, condition: string, values?: readonly string[]) {
    const removed = (statement: string) => sql(statement, values);
    const rows = `FROM ${quote(name)} WHERE ${condition}`;
    return virtual
      ? [removed(`SELECT 1 AS removed ${rows}`), removed(`DELETE ${rows}`)]
      : [removed(`DELETE ${rows} RETURNING 1 AS removed`)];
  }
  function data(w: string, a: string, generation?: Generation, check = checkPart): WorkspaceData {
    const scope = [w, a];
    const own = installed(w, a, generation);
    const handle: WorkspaceData = {
      async get<T>(collection: string, key: string) {
        check(collection, key);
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
        check(collection, key);
        const expected = options.expectedRevision;
        checkRevision(expected);
        const text = encode(value);
        const rows = await db.run(
          expected
            ? sql(
                `UPDATE clockify_addon_data SET value_json = ?, updated_at = ?, revision = revision + 1
                WHERE ${where} AND collection = ? AND item_key = ? AND revision = ? AND ${own.exists}
                RETURNING revision`,
                [text, now(), ...scope, collection, key, expected, ...own.params],
              )
            : sql(
                `INSERT INTO clockify_addon_data
                  (workspace_id, addon_id, collection, item_key, value_json, revision, updated_at)
                SELECT ?, ?, ?, ?, ?, 1, ? WHERE ${own.exists}
                ON CONFLICT (workspace_id, addon_id, collection, item_key) DO ${
                  expected === 0
                    ? "NOTHING"
                    : `UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at,
                  revision = clockify_addon_data.revision + 1`
                } RETURNING revision`,
                [...scope, collection, key, text, now(), ...own.params],
              ),
        );
        if (rows.length) return { ok: true, revision: sqlInt(rows[0].revision, "revision") };
        await require(w, a, generation);
        return { ok: false };
      },
      async delete(collection, key, options = {}) {
        check(collection, key);
        checkRevision(options.expectedRevision);
        const conditional = options.expectedRevision !== undefined;
        const guarded = generation !== undefined;
        const rows = await db.run(
          sql(
            `DELETE FROM clockify_addon_data WHERE ${where} AND collection = ? AND item_key = ?${
              conditional ? " AND revision = ?" : ""
            }${guarded ? ` AND ${own.exists}` : ""} RETURNING item_key`,
            [
              ...scope,
              collection,
              key,
              ...(conditional ? [options.expectedRevision!] : []),
              ...(guarded ? own.params : []),
            ],
          ),
        );
        if (!rows.length && guarded) await require(w, a, generation);
        return rows.length > 0;
      },
      async list<T>(
        collection: string,
        options: { prefix?: string; after?: string; limit?: number } = {},
      ) {
        check(collection);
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
    if (generation !== undefined) bound.set(handle, generation);
    return handle;
  }
  return {
    data,
    own: (w, a, generation) => data(w, a, generation, checkKey),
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
    async recordFailure(w, a, { id, path, event, payload, error, failedAt }, generation) {
      const own = installed(w, a, generation);
      const rows = await db.run(
        sql(
          `INSERT INTO clockify_addon_webhook_failures AS kept
            (id, workspace_id, addon_id, path, event, payload_json, attempts, error, failed_at)
           SELECT ?, ?, ?, ?, ?, ?, 1, ?, ? WHERE ${own.exists}
           ON CONFLICT (id) DO UPDATE SET attempts = kept.attempts + 1, error = excluded.error
             WHERE kept.workspace_id = excluded.workspace_id AND kept.addon_id = excluded.addon_id
           RETURNING id`,
          [id, w, a, path, event, JSON.stringify(payload), error, failedAt, ...own.params],
        ),
      );
      if (!rows.length && generation !== undefined) await require(w, a, generation);
      await db.run(oldFailures());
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
    async failedAt(w, a, failureId) {
      const row = await firstRow(
        db,
        sql(`SELECT failed_at FROM clockify_addon_webhook_failures WHERE id = ? AND ${where}`, [
          failureId,
          w,
          a,
        ]),
      );
      return row && sqlInt(row.failed_at, "failed_at");
    },
    async settleFailure(w, a, failureId) {
      await db.run(
        sql(`DELETE FROM clockify_addon_webhook_failures WHERE id = ? AND ${where}`, [
          failureId,
          w,
          a,
        ]),
      );
    },
    async forgetOldFailures() {
      await db.run(oldFailures());
    },
    async setProgress(w, a, subject, { done, total, message }, generation, owned) {
      const own = installed(w, a, generation);
      const rows = await db.run(
        sql(
          `INSERT INTO clockify_addon_job_progress
            (subject_id, generation, workspace_id, addon_id, done, total, message, updated_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE ${own.exists}${owned ? ` AND EXISTS (${owned.sql})` : ""}
           ON CONFLICT (workspace_id, addon_id, subject_id, generation) DO UPDATE SET done = excluded.done,
             total = excluded.total, message = excluded.message, updated_at = excluded.updated_at
           RETURNING subject_id`,
          [
            subject.id,
            subject.generation,
            w,
            a,
            done,
            total ?? null,
            message ?? null,
            now(),
            ...own.params,
            ...(owned?.params ?? []),
          ],
        ),
      );
      if (!rows.length && !owned) await require(w, a, generation);
      return rows.length > 0;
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
      const found = await installationTables();
      const results = await db.atomic(
        found.flatMap((table) => deletion(table, scoped(table), params(table, w, a))),
      );
      return results.reduce((sum, rows) => sum + rows.length, 0);
    },
    async sweep(w, a) {
      const found = await installationTables();
      const results = await db.atomic(
        found.flatMap((table) => {
          const name = quote(table.name);
          const one = w === undefined ? undefined : params(table, w, a ?? "");
          // A row without a workspace belongs to all of them, such as a default that a migration wrote.
          return deletion(
            table,
            `${one ? scoped(table) + " AND " : ""}${name}.workspace_id IS NOT NULL AND NOT EXISTS (
               SELECT 1 FROM clockify_installations i WHERE i.workspace_id = ${name}.workspace_id${
                 addonScoped(table)
                   ? ` AND (${name}.addon_id IS NULL OR i.addon_id = ${name}.addon_id)`
                   : ""
               })`,
            one,
          );
        }),
      );
      return results.reduce((sum, rows) => sum + rows.length, 0);
    },
    async residual(w, a) {
      // Read the database's own catalogue, not the add-on's declarations: a table keyed by any
      // column name, or one that holds the ID inside a value, still counts.
      const found = await catalogue(db);
      const pattern = "%" + w.replace(/[!%_]/g, "!$&") + "%";
      const counts: Record<string, number> = {};
      for (const table of found) {
        if (!table.columns.length) continue;
        const holds = table.columns
          .map((column) => `CAST(${quote(column)} AS TEXT) LIKE ? ESCAPE '!'`)
          .join(" OR ");
        const addon = addonScoped(table);
        const row = await firstRow(
          db,
          sql(
            `SELECT COUNT(*) AS n FROM ${quote(table.name)} WHERE (${holds})${
              addon ? " AND addon_id = ?" : ""
            }`,
            [...table.columns.map(() => pattern), ...(addon ? [a] : [])],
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

/** How long the claim of a process that ended keeps the others from the migrations of an installation. */
const MIGRATION_CLAIM_MS = 30_000;
const MAX_CLAIM_POLL_MS = 250;

/** Do `work` while no other process migrates this installation. */
async function whileClaimed<T>(own: WorkspaceData, work: () => Promise<T>): Promise<T> {
  const key = "claim";
  const write = (until: number, expectedRevision: number) =>
    own.put(KIT_COLLECTIONS.migrations, key, { until }, { expectedRevision });
  const claim = (from: number) => write(Date.now() + MIGRATION_CLAIM_MS, from);
  let revision: number | undefined;
  for (let delay = 5; revision === undefined; delay = Math.min(delay * 2, MAX_CLAIM_POLL_MS)) {
    const held = await own.get<{ until: number }>(KIT_COLLECTIONS.migrations, key);
    const taken =
      held && held.value.until > Date.now() ? undefined : await claim(held?.revision ?? 0);
    if (taken?.ok) revision = taken.revision;
    else await new Promise((resolve) => setTimeout(resolve, delay));
  }
  let renewal = Promise.resolve();
  const timer = setInterval(() => {
    renewal = renewal
      .then(async () => {
        const renewed = await claim(revision!);
        if (renewed.ok) revision = renewed.revision;
      })
      // The next renewal tries again. Without one, the claim ends.
      .catch(() => undefined);
  }, MIGRATION_CLAIM_MS / 3);
  try {
    return await work();
  } finally {
    clearInterval(timer);
    await renewal;
    // The claim ends by itself when this fails, as it does without the installation.
    await write(0, revision).catch(() => undefined);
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
  const last = migrations?.at(-1)?.version;
  if (!migrations || !last || (await kit.dataVersion(workspaceId, addonId)) >= last) return [];
  return whileClaimed(kit.own(workspaceId, addonId), () =>
    runMigrations(kit, migrations, db, workspaceId, addonId, report),
  );
}

async function runMigrations(
  kit: Kit,
  migrations: readonly InstallMigration[],
  db: SqlDatabase | undefined,
  workspaceId: string,
  addonId: string,
  report: (version: number, outcome: "applied" | "failed") => void,
): Promise<number[]> {
  const applied: number[] = [];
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
