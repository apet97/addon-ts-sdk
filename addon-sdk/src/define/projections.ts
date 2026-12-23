import type { WebhookEventName } from "@apet97/clockify115-sdk/webhook-events";
import { jobFenceErrorOf, markAdvanced, type FencedAtomic } from "../jobs/fence";
import { installationSource } from "../stores/schema";
import {
  firstRow,
  migrate,
  sql,
  sqlInt,
  sqlText,
  type SqlDatabase,
  type SqlRow,
  type SqlStatement,
  type SqlValue,
} from "../stores/sql";
import { AddonDefinitionError, entries, slug, type Collection } from "./common";
import { InstallationRemoved } from "./context";
import { currentRecord, recordOrGone, type EntryDelivery } from "./deliveries";
import { isOutage } from "./failures";
import type { WebhookContext, Webhook } from "./handlers";
import type { AddonJobContext, JobDefinition } from "./jobs";
import { KIT_COLLECTIONS } from "./kit-collections";
import type { Uses } from "./policy";
import {
  decide,
  entryRow,
  inScope,
  observe,
  type Observation,
  PROJECTION_FIELDS,
  type EntryRow,
  type ProjectedEntry,
  type ProjectionField,
  type ProjectionFieldValues,
  type ProjectionScope,
  type ProjectionWrite,
  type StoredEntry,
} from "./projection-rules";
import { COMPLETE_LIST, inOrder, listAll } from "./reports";
import type { Values } from "./settings";
import { once } from "../shared/once";

const loadDates = /* @__PURE__ */ once(() => import("@apet97/clockify115-sdk/dates"));
const loadIter = /* @__PURE__ */ once(() => import("@apet97/clockify115-sdk/iter"));

/**
 * The deliveries that tell a time-entry projection to read one entry again. A split sends TIME_ENTRY_UPDATED for its
 * first part and NEW_TIME_ENTRY for its second, and an undone deletion sends NEW_TIME_ENTRY with the old ID, so
 * TIME_ENTRY_SPLIT and TIME_ENTRY_RESTORED would add nothing.
 */
export const PROJECTION_EVENTS = [
  "NEW_TIME_ENTRY",
  "NEW_TIMER_STARTED",
  "TIMER_STOPPED",
  "TIME_ENTRY_UPDATED",
  "TIME_ENTRY_DELETED",
] as const satisfies readonly WebhookEventName[];
export type ProjectionEvent = (typeof PROJECTION_EVENTS)[number];

const DAY_MS = 86_400_000;
/** The operations that a delivery and the reconcile job of a time-entry projection call. */
const DELIVERY_USES = ["timeEntries.get"] as const satisfies readonly Uses[];
const RECONCILE_USES = [
  "users.list",
  "timeEntries.listForUser",
  "timeEntries.get",
] as const satisfies readonly Uses[];
/** How often a delivery reads and decides again when another writer changed the row first. */
const WRITE_ATTEMPTS = 3;
/**
 * How many people one step of a reconcile stores. D1 takes 1,000 queries in one run of a Worker, and a step costs three
 * besides those of the lists. A run that ends early repeats its last step.
 */
const PEOPLE_IN_STEP = 8;
/** Statements in one transaction of a reconcile. D1 counts it as one query, and ends one that takes 30 seconds. */
const WRITES = 500;
/** Rows that a reconcile reads by ID before it stores the answers. */
const READS_IN_STEP = 50;
/** So many reads in a row without an answer of Clockify end a reconcile, and the next run goes on there. */
const OUTAGE = 8;
/** A reconcile that stopped longer ago than this begins again: most of what it did is as old. */
const POINT_MS = DAY_MS;
/** Rows that one reconcile reads again by ID before it removes them. The next run reads the rest. */
const MAX_CONFIRMED = 1_000;
const NAME = /^[a-z][a-z0-9_]{0,47}$/;
/** The words that SQLite or PostgreSQL refuses as a table name without quotes. */
const RESERVED: ReadonlySet<string> = new Set(
  `add all alter analyse analyze and any array as asc asymmetric authorization autoincrement
  between binary both case cast check collate collation column commit concurrently constraint
  create cross current_catalog current_date current_role current_schema current_time
  current_timestamp current_user default deferrable delete desc distinct do drop else end escape
  except exists false fetch for foreign freeze from full grant group having if ilike in index
  initially inner insert intersect into is isnull join lateral leading left like limit localtime
  localtimestamp natural not nothing notnull null offset on only or order outer overlaps placing
  primary references returning right select session_user set similar some symmetric system_user
  table tablesample then to trailing transaction true union unique update user using values
  variadic verbose when where window with`.split(/\s+/),
);

export interface ProjectionSpec<F extends ProjectionField = ProjectionField> {
  /** The projection name, which is also its table name: lower-case letters, digits and `_`. */
  readonly name: string;
  readonly source: "timeEntries";
  /** Columns to keep besides the entry's ID, user, start and end. */
  readonly fields?: readonly F[];
  /** Keep a running timer as a row without an end. Without it, the table holds finished entries only. */
  readonly running: boolean;
  /** Keep entries that started in the last `days` days. Without it, every entry. */
  readonly since?: { readonly days: number };
}

/** What `changed` gets after a delivery: the stored row before and after it. A deleted or absent entry is undefined. */
export interface ProjectionChange<F extends ProjectionField = never> {
  readonly before: ProjectedEntry<F> | undefined;
  readonly after: ProjectedEntry<F> | undefined;
}

/** What one complete reconcile did. `corrected` counts the rows it added, changed or marked deleted. */
export interface ProjectionReconciled {
  readonly users: number;
  readonly entries: number;
  readonly corrected: number;
}

/** What the read API needs from a handler context: a webhook, component, action, link or job context has both. */
export interface ProjectionReader {
  readonly db: SqlDatabase | undefined;
  readonly workspaceId: string;
}
interface ProjectionWriter extends ProjectionReader {
  readonly addonId: string;
}

type FilterValues = ProjectionFieldValues & { readonly userId: string };

export interface ProjectionFilter<F extends ProjectionField = never> {
  /** Only entries that started at or after this instant, in epoch milliseconds. */
  readonly startedFrom?: number;
  /** Only entries that started before this instant, in epoch milliseconds. */
  readonly startedBefore?: number;
  /** Only entries whose user or declared field has this value, or one of these values. */
  readonly where?: {
    readonly [K in F | "userId"]?: FilterValues[K] | readonly FilterValues[K][];
  };
}

interface ProjectionHooks<F extends ProjectionField, C extends Uses, R extends Uses> {
  /**
   * Runs after each delivery, when the table is already right. It also runs for a repeated delivery, so it must be safe
   * to run twice. `ctx.clockify` has the operations in `uses`.
   */
  readonly changed?: {
    readonly uses?: readonly C[];
    handler(ctx: WebhookContext<ProjectionEvent, C>, change: ProjectionChange<F>): unknown;
  };
  /** Runs in the reconcile job after each complete reconcile. `ctx.clockify` has the operations in `uses`. */
  readonly reconciled?: {
    readonly uses?: readonly R[];
    handler(ctx: AddonJobContext<R>, result: ProjectionReconciled): unknown;
  };
}

/** A projection as `defineAddon` reads it. `defineProjection` makes one. */
export interface DeclaredProjection {
  readonly name: string;
  /** The name of the hourly job that reconciles the table. `ctx.jobs.start(projection.job)` starts it now. */
  readonly job: string;
  readonly source: "timeEntries";
  readonly fields: readonly ProjectionField[];
  readonly running: boolean;
  readonly since?: { readonly days: number };
  /** The operations that the kit calls to keep the table. The `uses` of `changed` and `reconciled` come on top. */
  readonly uses: readonly Uses[];
  /** The SQL that creates the table and its indexes. The kit runs it once, before the add-on's own migrations. */
  readonly statements: readonly string[];
  /** The rows of this workspace, by start and ID. A deleted entry is never among them. */
  rows(ctx: ProjectionReader): Promise<EntryRow[]>;
  readonly changed?: {
    readonly uses?: readonly Uses[];
    handler(ctx: never, change: never): unknown;
  };
  readonly reconciled?: {
    readonly uses?: readonly Uses[];
    handler(ctx: never, result: ProjectionReconciled): unknown;
  };
}

export interface Projection<F extends ProjectionField = never> extends DeclaredProjection {
  readonly fields: readonly F[];
  /** The rows of this workspace that pass the filter, by start and ID. A deleted entry is never among them. */
  rows(ctx: ProjectionReader, filter?: ProjectionFilter<F>): Promise<ProjectedEntry<F>[]>;
  /** The same projection with add-on code that runs after a delivery or after a reconcile. */
  with<const C extends Uses = never, const R extends Uses = never>(
    hooks: ProjectionHooks<F, C, R>,
  ): Projection<F>;
}

const COLUMNS: Readonly<Record<ProjectionField, { name: string; type: string; empty: SqlValue }>> =
  {
    projectId: { name: "project_id", type: "TEXT", empty: null },
    taskId: { name: "task_id", type: "TEXT", empty: null },
    billable: { name: "billable", type: "INTEGER NOT NULL", empty: 0 },
    description: { name: "description", type: "TEXT NOT NULL", empty: "" },
  };

const fieldColumns = (projection: DeclaredProjection) =>
  projection.fields.map((field) => COLUMNS[field].name);
const valueColumns = (projection: DeclaredProjection) => [
  "user_id",
  "started_at",
  "ended_at",
  ...fieldColumns(projection),
];

function sqlValue(value: string | number | boolean | null | undefined): SqlValue {
  return typeof value === "boolean" ? Number(value) : (value ?? null);
}

function rowValues(projection: DeclaredProjection, row: EntryRow): SqlValue[] {
  return [
    row.userId,
    row.startedAt,
    row.endedAt,
    ...projection.fields.map((field) => sqlValue(row[field])),
  ];
}

function readRow(projection: DeclaredProjection, row: SqlRow): EntryRow {
  const read = {
    projectId: () => (row.project_id === null ? null : sqlText(row.project_id, "project_id")),
    taskId: () => (row.task_id === null ? null : sqlText(row.task_id, "task_id")),
    billable: () => sqlInt(row.billable, "billable") === 1,
    description: () => sqlText(row.description, "description"),
  } satisfies Record<ProjectionField, () => unknown>;
  return {
    id: sqlText(row.id, "id"),
    userId: sqlText(row.user_id, "user_id"),
    startedAt: sqlInt(row.started_at, "started_at"),
    endedAt: row.ended_at === null ? null : sqlInt(row.ended_at, "ended_at"),
    ...Object.fromEntries(projection.fields.map((field) => [field, read[field]()])),
  };
}

function readStored(projection: DeclaredProjection, row: SqlRow): StoredEntry {
  const at = sqlInt(row.observed_at, "observed_at");
  return sqlInt(row.gone, "gone") === 1
    ? { at, gone: true }
    : { at, gone: false, row: readRow(projection, row) };
}

const live = (stored: StoredEntry | undefined) => (stored?.gone === false ? stored.row : undefined);

function database(db: SqlDatabase | undefined): SqlDatabase {
  if (!db) throw new AddonDefinitionError("Projections require SQL storage.");
  return db;
}

/** The table of a projection and its two indexes. */
function tableStatements(name: string, fields: readonly ProjectionField[]): string[] {
  const columns = fields.map((field) => `${COLUMNS[field].name} ${COLUMNS[field].type}, `);
  return [
    `CREATE TABLE ${name} (workspace_id TEXT NOT NULL, id TEXT NOT NULL, user_id TEXT NOT NULL, started_at BIGINT NOT NULL, ended_at BIGINT, ${columns.join("")}observed_at BIGINT NOT NULL, gone INTEGER NOT NULL, PRIMARY KEY (workspace_id, id))`,
    `CREATE INDEX ${name}_by_user ON ${name} (workspace_id, user_id)`,
    `CREATE INDEX ${name}_by_start ON ${name} (workspace_id, started_at)`,
  ];
}

/**
 * Create each projection's table once. It runs before the add-on's own migrations, so they can add an index. After a
 * change of `fields` the statements differ, and a migration of the add-on adds the column.
 */
export async function migrateProjections(
  db: SqlDatabase | undefined,
  key: string,
  projections: readonly DeclaredProjection[] = [],
  now?: () => number,
): Promise<void> {
  for (const projection of projections)
    await migrate(database(db), {
      namespace: `addon:${key}:projection:${projection.name}`,
      migrations: [{ version: 1, statements: projection.statements }],
      statementsMayChange: true,
      now,
    });
}

/**
 * The statement that applies one decision. It changes the row only while the row is still what the decision read
 * (`stored`), and returns the ID when it did. It adds a row only while the add-on is installed: an uninstall that
 * overtook the read has already emptied the table, and nothing would delete the row later. With `replace`, a row that
 * the decision did not read gives way when it is not newer.
 */
function writeStatement(
  projection: DeclaredProjection,
  { db, workspaceId, addonId }: ProjectionWriter,
  id: string,
  stored: StoredEntry | undefined,
  write: Exclude<ProjectionWrite, { kind: "keep" }>,
  replace = false,
): SqlStatement {
  const { name } = projection;
  const columns = valueColumns(projection);
  if (!stored) {
    const values =
      write.kind === "put"
        ? rowValues(projection, write.row)
        : ["", 0, null, ...projection.fields.map((field) => COLUMNS[field].empty)];
    const conflict = replace
      ? `UPDATE SET ${[...columns, "observed_at", "gone"].map((column) => `${column} = excluded.${column}`).join(", ")} WHERE ${name}.observed_at <= excluded.observed_at`
      : "NOTHING";
    return sql(
      `INSERT INTO ${name} (workspace_id, id, ${columns.join(", ")}, observed_at, gone) SELECT workspace_id, ${columns.map(() => "?, ").join("")}?, ?, ? ${installationSource(database(db))} ON CONFLICT (workspace_id, id) DO ${conflict} RETURNING id`,
      [id, ...values, write.at, write.kind === "put" ? 0 : 1, workspaceId, addonId],
    );
  }
  const unchanged = [workspaceId, id, stored.at, stored.gone ? 1 : 0];
  const where = "WHERE workspace_id = ? AND id = ? AND observed_at = ? AND gone = ? RETURNING id";
  return write.kind === "put"
    ? sql(
        `UPDATE ${name} SET ${columns.map((column) => `${column} = ?, `).join("")}observed_at = ?, gone = 0 ${where}`,
        [...rowValues(projection, write.row), write.at, ...unchanged],
      )
    : sql(
        `UPDATE ${name} SET observed_at = ?${write.kind === "tombstone" ? ", gone = 1" : ""} ${where}`,
        [write.at, ...unchanged],
      );
}

const selectStored = (projection: DeclaredProjection) =>
  `SELECT id, ${valueColumns(projection).join(", ")}, observed_at, gone FROM ${projection.name}`;

// The functions below take the context and not its client. scripts/generate-helper-operations.mjs reads a call on a
// client parameter as a helper's own call, and would list defineAddon as a helper that calls Clockify.
interface EntryReader {
  readonly timeEntries: { get(request: { timeEntryId: string }): PromiseLike<unknown> };
}
interface DeliveryContext extends ProjectionWriter, EntryDelivery {
  readonly clockify: EntryReader;
}
type Page<Item> = PromiseLike<readonly Item[]>;
interface ReconcileContext extends ProjectionWriter {
  /** The add-on's clock. It orders observations and bounds `since`. */
  now(): number;
  readonly clockify: {
    readonly users: { list(request: never): Page<{ readonly id: string }> };
    readonly timeEntries: EntryReader["timeEntries"] & {
      listForUser(request: never): Page<unknown>;
    };
  };
  readonly fencedAtomic: FencedAtomic;
  progress(report: { readonly done: number; readonly total: number }): Promise<void>;
}

function scopeAt(projection: DeclaredProjection, at: number): ProjectionScope {
  return {
    running: projection.running,
    ...(projection.since && { from: at - projection.since.days * DAY_MS }),
  };
}

/**
 * Which entries a projection keeps at `now`, a reading of the add-on's clock (`ctx.now()`, or `world.now()` under
 * `checkInvariants`). The rule that `checkInvariants` adds reads the window through it.
 */
export const scopeNow = (projection: DeclaredProjection, now: number) => scopeAt(projection, now);

/** What the read of one entry says that started at `at`. Without an entry, Clockify no longer has it. */
const observed = (projection: DeclaredProjection, entry: unknown, at: number) =>
  observe(
    entry === undefined ? undefined : entryRow(entry, projection.fields),
    scopeAt(projection, at),
    at,
  );

/**
 * Apply one webhook delivery: read its entry as it is now, decide against the stored row and write the decision.
 * `currentRecord` says when an entry is gone. A failure it throws fails the delivery, and Clockify sends it again.
 * Returns the stored row before and after.
 */
export async function applyDelivery(
  projection: DeclaredProjection,
  ctx: DeliveryContext,
): Promise<ProjectionChange<ProjectionField>> {
  const db = database(ctx.db);
  const { id } = ctx.payload;
  // When the read started that gave the answer: it orders this observation among the others.
  let at = ctx.now();
  const entry = await currentRecord(ctx, () => {
    at = ctx.now();
    return ctx.clockify.timeEntries.get({ timeEntryId: id });
  });
  const seen = observed(projection, entry, at);
  const select = sql(`${selectStored(projection)} WHERE workspace_id = ? AND id = ?`, [
    ctx.workspaceId,
    id,
  ]);
  const installed = sql(`SELECT addon_id ${installationSource(db)}`, [
    ctx.workspaceId,
    ctx.addonId,
  ]);
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
    const found = (await db.run(select)).at(0);
    const stored = found && readStored(projection, found);
    const before = live(stored) as ProjectedEntry<ProjectionField> | undefined;
    const write = decide(stored, seen);
    if (write.kind === "keep") return { before, after: before };
    const written = await db.run(writeStatement(projection, ctx, id, stored, write));
    if (written.length)
      return {
        before,
        after:
          write.kind === "put"
            ? (write.row as ProjectedEntry<ProjectionField>)
            : write.kind === "seen"
              ? before
              : undefined,
      };
    // Another delivery added the row, or the add-on was removed while this one ran.
    if (!stored && !(await db.run(installed)).length)
      throw new InstallationRemoved("The installation is no longer available.");
  }
  throw new Error(
    `Projection ${projection.name}: entry ${id} changed ${WRITE_ATTEMPTS} times while a delivery was applied.`,
  );
}

/** Every entry of one user in the window, and those just around it: the caller cuts with `inScope`. */
async function listEntries(
  projection: DeclaredProjection,
  ctx: ReconcileContext,
  userId: string,
  scope: ProjectionScope,
): Promise<Map<string, EntryRow>> {
  const { iterAll } = await loadIter();
  const list = (sent: object) =>
    ctx.clockify.timeEntries.listForUser(sent as never) as Promise<readonly unknown[]>;
  let request: { userId: string; start?: string } = { userId };
  if (scope.from !== undefined) {
    // Clockify reads the bound in the installing user's time zone, so the peer widens it; `inScope` cuts exactly.
    const { entryListBounds } = await loadDates();
    const from = new Date(scope.from).toISOString();
    request = { userId, start: entryListBounds({ start: from, end: from }).start };
  }
  const listed = new Map<string, EntryRow>();
  // Only the row of an entry stays in memory: the lists of eight people arrive at the same time.
  for await (const entry of iterAll(list, request, COMPLETE_LIST)) {
    const row = entryRow(entry, projection.fields);
    listed.set(row.id, row);
  }
  return listed;
}

/** What one complete list said about one person's entries. `at` is when its read started. */
interface PersonList {
  readonly userId: string;
  readonly at: number;
  readonly scope: ProjectionScope;
  readonly listed: ReadonlyMap<string, EntryRow>;
}

/** How far a reconcile came: everybody up to this user ID had their turn. The counts are those of the result. */
interface Point extends Omit<ProjectionReconciled, "users"> {
  readonly after: string;
  /** How many reads failed so far. */
  readonly failed: number;
  /** How many stored rows that no list has this pass left as they are, for want of a read by ID. */
  readonly unconfirmed: number;
}

/**
 * Make the table equal to Clockify's entries, eight people at a time in the order of their IDs. Their rows change only
 * after their whole lists arrived: a failed or partial page throws first. A list alone removes no row: an entry can move
 * to an earlier page while the list is read, so each row that a list lacks is read by its ID first. Every write commits
 * only while the run owns its job. Each step stores how far the run came, together with its rows, so the next run goes on
 * there when this one ends early: a restart, a Clockify that does not answer, or a Worker that used up its queries or its
 * time. A read that Clockify refuses leaves the rows that it was about, the others get their turn, and the run ends as
 * failed.
 */
export async function reconcileProjection(
  projection: DeclaredProjection,
  ctx: ReconcileContext,
): Promise<ProjectionReconciled> {
  const db = database(ctx.db);
  const { workspaceId, addonId } = ctx;
  const startedAt = ctx.now();
  const pointKey = [workspaceId, addonId, KIT_COLLECTIONS.projections, projection.name];
  const saved = await firstRow(
    db,
    sql(
      `SELECT value_json FROM clockify_addon_data
       WHERE workspace_id = ? AND addon_id = ? AND collection = ? AND item_key = ? AND updated_at > ?`,
      [...pointKey, startedAt - POINT_MS],
    ),
  );
  const point = saved && (JSON.parse(sqlText(saved.value_json, "value_json")) as Point);
  let {
    after,
    entries: listedEntries,
    corrected,
    failed,
    unconfirmed,
  } = point ?? { after: "", entries: 0, corrected: 0, failed: 0, unconfirmed: 0 };
  let failure: { readonly of: string; readonly error: unknown } | undefined;
  let silent = 0;
  // Reads that stopped the run before this one at the same place do not stop this one: others wait behind them.
  let again = point !== undefined;
  let confirmed = 0;

  const storedWhere = async (condition: string, params: readonly SqlValue[]) =>
    new Map(
      (
        await db.run(
          sql(`${selectStored(projection)} WHERE workspace_id = ? AND ${condition}`, [
            workspaceId,
            ...params,
          ]),
        )
      ).map((row) => [sqlText(row.id, "id"), readStored(projection, row)]),
    );

  /** Count a failed read, or end the run when Clockify does not answer at all. */
  async function fail(of: string, error: unknown): Promise<void> {
    if (jobFenceErrorOf(error)) throw error;
    failure ??= { of, error };
    failed++;
    silent = (await isOutage(error)) ? silent + 1 : 0;
    if (silent < OUTAGE) return;
    if (!again) throw error;
    again = false;
    silent = 0;
  }

  /** Decide and write. With `moved`, the transaction of the last writes also stores how far the run came. */
  async function apply(
    seen: ReadonlyMap<string, Observation>,
    stored: ReadonlyMap<string, StoredEntry>,
    moved = false,
  ) {
    const statements = [...seen].flatMap(([id, observation]) => {
      const kept = stored.get(id);
      const write = decide(kept, observation);
      // A row that is right stays as it is: its new time would cost one write for each entry and hour.
      return write.kind === "keep" || write.kind === "seen"
        ? []
        : // The table can hold a row that `stored` lacks under another user, or without one: the entry moved, an add-on's
          // migration copied the row, or a tombstone never had a user.
          [writeStatement(projection, ctx, id, kept, write, true)];
    });
    if (moved) {
      const next: Point = {
        after,
        entries: listedEntries,
        corrected: corrected + statements.length,
        failed,
        unconfirmed,
      };
      statements.push(
        sql(
          `INSERT INTO clockify_addon_data (workspace_id, addon_id, collection, item_key, value_json, revision, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, ?)
           ON CONFLICT (workspace_id, addon_id, collection, item_key)
             DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
          [...pointKey, JSON.stringify(next), ctx.now()],
        ),
      );
    }
    for (let next = 0; next < statements.length; next += WRITES) {
      const written = (await ctx.fencedAtomic(statements.slice(next, next + WRITES))).flat().length;
      corrected += written;
      if (written || (moved && after)) markAdvanced(ctx.fencedAtomic);
    }
  }

  /** Read each stored row that no list has by its ID: a row is removed only when Clockify does not find the entry. */
  async function confirm(rows: ReadonlyMap<string, StoredEntry>, moved = false): Promise<void> {
    const ids = [...rows.keys()].slice(0, MAX_CONFIRMED - confirmed);
    confirmed += ids.length;
    unconfirmed += rows.size - ids.length;
    let seen = new Map<string, Observation>();
    const reads = inOrder(ids, async (id) => {
      const at = ctx.now();
      try {
        const entry = await recordOrGone(() => ctx.clockify.timeEntries.get({ timeEntryId: id }));
        return { id, observation: observed(projection, entry, at) };
      } catch (error) {
        return { id, error };
      }
    });
    for await (const read of reads) {
      if ("error" in read) {
        await fail(`entry ${read.id}`, read.error);
        continue;
      }
      silent = 0;
      seen.set(read.id, read.observation);
      if (seen.size < READS_IN_STEP) continue;
      await apply(seen, rows);
      seen = new Map();
    }
    await apply(seen, rows, moved);
  }

  /** Bring the rows of these people to what their lists say. */
  async function store(step: readonly PersonList[]): Promise<void> {
    if (!step.length) return apply(new Map(), new Map(), true);
    const people = step.map(({ userId }) => userId);
    const stored = await storedWhere(`user_id IN (${people.map(() => "?").join(", ")})`, people);
    const seen = new Map<string, Observation>();
    const missing = new Map(
      [...stored].filter(
        ([, kept]) =>
          !kept.gone &&
          // The end of the reconcile removes a row that left the window.
          step.every(({ scope }) => scope.from === undefined || kept.row.startedAt >= scope.from),
      ),
    );
    for (const { at, scope, listed } of step)
      for (const [id, row] of listed) {
        missing.delete(id);
        const present = inScope(row, scope);
        if (present) listedEntries++;
        else if (!stored.has(id)) continue;
        // An entry can move to another person between their two lists. The later one counts.
        if ((seen.get(id)?.at ?? at) <= at)
          seen.set(id, present ? { at, kind: "present", row } : { at, kind: "absent" });
      }
    await apply(seen, stored, !missing.size);
    if (missing.size) await confirm(missing, true);
  }

  const users = (
    await listAll(
      (sent: { status: string; "include-roles": boolean }) =>
        ctx.clockify.users.list(sent as never),
      { status: "ALL", "include-roles": false },
    )
  )
    .map(({ id }) => id)
    .sort();
  const left = users.filter((id) => id > after);
  let step: PersonList[] = [];
  let done = users.length - left.length;
  const lists = inOrder(left, async (userId) => {
    const at = ctx.now();
    const scope = scopeAt(projection, at);
    try {
      return { userId, at, scope, listed: await listEntries(projection, ctx, userId, scope) };
    } catch (error) {
      return { userId, error };
    }
  });
  if (!point) await apply(new Map(), new Map(), true);
  for await (const read of lists) {
    if ("error" in read) await fail(`the entries of user ${read.userId}`, read.error);
    else {
      silent = 0;
      step.push(read);
    }
    after = read.userId;
    if (++done % PEOPLE_IN_STEP && done < users.length) continue;
    await store(step);
    again = false;
    step = [];
    await ctx.progress({ done, total: users.length });
  }
  // Rows that an add-on's migration copied without a user, and that no user's list has.
  await confirm(await storedWhere("user_id = '' AND gone = 0", []));
  // Every list of this run started after `startedAt`, so no list of this run can bring an older tombstone's entry back.
  const { from } = scopeAt(projection, startedAt);
  await ctx.fencedAtomic([
    sql(`DELETE FROM ${projection.name} WHERE workspace_id = ? AND gone = 1 AND observed_at < ?`, [
      workspaceId,
      startedAt,
    ]),
    ...(from === undefined
      ? []
      : [
          // An entry that left the window. A tombstone stays until the statement above takes it.
          sql(
            `DELETE FROM ${projection.name} WHERE workspace_id = ? AND gone = 0 AND started_at < ?`,
            [workspaceId, from],
          ),
        ]),
    sql(
      "DELETE FROM clockify_addon_data WHERE workspace_id = ? AND addon_id = ? AND collection = ? AND item_key = ?",
      pointKey,
    ),
  ]);
  if (failed)
    throw new Error(
      `Projection ${projection.name}: ${
        failure
          ? `this run could not read ${failure.of}${failed > 1 ? ` and ${failed - 1} more` : ""}`
          : "an earlier run could not read all entries, and this one went on after it"
      }. The next run reads everybody's entries again.`,
      failure && { cause: failure.error },
    );
  if (unconfirmed)
    throw new Error(
      `Projection ${projection.name}: one run reads at most ${MAX_CONFIRMED} of the stored entries that no list has, and ${unconfirmed} are left. The next run reads them.`,
    );
  return { users: users.length, entries: listedEntries, corrected };
}

/**
 * Whether a column has one of the values of a JSON list, which is one parameter. D1 takes 100 parameters in a statement,
 * and a filter can name hundreds of people.
 */
const inList = (column: string, { dialect }: SqlDatabase) =>
  dialect === "postgres"
    ? `${column}::text IN (SELECT jsonb_array_elements_text(?::jsonb))`
    : `${column} IN (SELECT value FROM json_each(?))`;

async function readRows(
  projection: DeclaredProjection,
  ctx: ProjectionReader,
  filter: ProjectionFilter<ProjectionField> = {},
): Promise<EntryRow[]> {
  const db = database(ctx.db);
  const conditions = ["workspace_id = ?", "gone = 0"];
  const params: SqlValue[] = [ctx.workspaceId];
  if (filter.startedFrom !== undefined) {
    conditions.push("started_at >= ?");
    params.push(filter.startedFrom);
  }
  if (filter.startedBefore !== undefined) {
    conditions.push("started_at < ?");
    params.push(filter.startedBefore);
  }
  const where: Record<string, unknown> = filter.where ?? {};
  for (const [field, wanted] of Object.entries(where)) {
    const column =
      field === "userId"
        ? "user_id"
        : projection.fields.includes(field as ProjectionField) &&
          COLUMNS[field as ProjectionField].name;
    if (!column) throw new TypeError(`Projection ${projection.name} does not keep ${field}.`);
    // A filter that nobody chose, such as an optional field of a query. `null` asks for the entries without a value.
    if (wanted === undefined) continue;
    const values = (Array.isArray(wanted) ? wanted : [wanted]) as (string | boolean | null)[];
    if (!values.length) return [];
    const given = values.filter((value) => value !== null).map(sqlValue);
    const either = given.length < values.length ? [`${column} IS NULL`] : [];
    if (given.length === 1) {
      either.push(`${column} = ?`);
      params.push(...given);
    } else if (given.length) {
      either.push(inList(column, db));
      params.push(JSON.stringify(given));
    }
    conditions.push(`(${either.join(" OR ")})`);
  }
  const rows = await db.run(
    sql(
      `${selectStored(projection)} WHERE ${conditions.join(" AND ")} ORDER BY started_at, id`,
      params,
    ),
  );
  return rows.map((row) => readRow(projection, row));
}

/**
 * Declare a local copy of the workspace's time entries that the kit keeps correct: it owns the table, the webhooks, the
 * order of changes, the hourly reconcile and the deletes. Pass it to `defineAddon` in `projections` and read it with
 * `rows(ctx)`. The add-on needs an SQL store and does not subscribe to the time-entry events itself.
 */
export function defineProjection<const F extends ProjectionField = never>(
  spec: ProjectionSpec<F>,
): Projection<F> {
  const { name, source, running, since } = spec;
  const fields = [...new Set(spec.fields ?? [])];
  if (typeof name !== "string" || !NAME.test(name) || name.startsWith("clockify_"))
    throw new AddonDefinitionError(
      `Name a projection with lower-case letters, digits and _, starting with a letter and not with clockify_: ${JSON.stringify(name)}.`,
    );
  if (RESERVED.has(name))
    throw new AddonDefinitionError(
      `A projection cannot have the name ${name}: it is also the table's name, and SQL reserves that word.`,
    );
  if ((source as string) !== "timeEntries")
    throw new AddonDefinitionError(`Projection ${name}: the source must be "timeEntries".`);
  const unknown = fields.find((field) => !PROJECTION_FIELDS.includes(field));
  if (unknown !== undefined)
    throw new AddonDefinitionError(
      `Projection ${name} cannot keep ${String(unknown)}. Use ${PROJECTION_FIELDS.join(", ")}.`,
    );
  if (typeof running !== "boolean")
    throw new AddonDefinitionError(`Projection ${name}: set running to true or false.`);
  if (since !== undefined && !(Number.isSafeInteger(since.days) && since.days > 0))
    throw new AddonDefinitionError(
      `Projection ${name}: since.days must be a whole number of days.`,
    );
  const declared = {
    name,
    job: `projection.${name}`,
    source,
    fields,
    running,
    ...(since && { since: { days: since.days } }),
    uses: [...new Set<Uses>([...DELIVERY_USES, ...RECONCILE_USES])],
    statements: tableStatements(name, fields),
  };
  type Hooks = Pick<DeclaredProjection, "changed" | "reconciled">;
  const build = (hooks: Hooks): Projection<F> => {
    const projection: Projection<F> = {
      ...declared,
      ...hooks,
      rows: (ctx, filter) =>
        readRows(projection, ctx, filter as ProjectionFilter<ProjectionField>) as Promise<
          ProjectedEntry<F>[]
        >,
      with: (added) => build({ ...hooks, ...(added as Hooks) }),
    };
    return projection;
  };
  return build({});
}

type AnyWebhook = Webhook<WebhookEventName, Uses, Values>;
type AnyJob = JobDefinition<Uses, Values>;

/**
 * Add what each projection needs to the add-on's own webhooks and jobs: one subscription for each event, on its own
 * path, and one hourly job.
 */
export function withProjections(
  projections: readonly DeclaredProjection[] | undefined,
  own: {
    readonly webhooks?: Collection<AnyWebhook>;
    readonly jobs?: Readonly<Record<string, AnyJob>>;
  },
): { webhooks?: Collection<AnyWebhook>; jobs?: Readonly<Record<string, AnyJob>> } {
  if (projections === undefined) return own;
  if (!Array.isArray(projections))
    throw new AddonDefinitionError("Declare projections as a list of defineProjection results.");
  if (projections.length > 1)
    throw new AddonDefinitionError(
      "Declare one projection. This version keeps one copy of the time entries.",
    );
  const webhooks: AnyWebhook[] = [];
  const jobs: Record<string, AnyJob> = {};
  for (const projection of projections as readonly DeclaredProjection[]) {
    if (typeof projection.job !== "string" || !Array.isArray(projection.fields))
      throw new AddonDefinitionError("Make each projection with defineProjection.");
    const { name, job, changed, reconciled } = projection;
    if (own.jobs && Object.hasOwn(own.jobs, job))
      throw new AddonDefinitionError(
        `Projection ${name} owns the job ${job}. Rename the other. To change a compiled add-on, call redefineAddon.`,
      );
    const taken = entries(own.webhooks)
      .flatMap(([, spec]) => spec.events)
      .find((event) => (PROJECTION_EVENTS as readonly string[]).includes(event));
    if (taken !== undefined)
      throw new AddonDefinitionError(
        `Projection ${name} receives ${taken}. Remove the webhook on it and react in the projection's changed handler.`,
      );
    for (const event of PROJECTION_EVENTS) {
      const spec: Webhook<ProjectionEvent, Uses, Values> = {
        id: `${job}.${event}`,
        events: event,
        path: `/projections/${name}/${slug(event)}`,
        uses: [...DELIVERY_USES, ...(changed?.uses ?? [])],
        async handler(ctx) {
          const change = await applyDelivery(projection, ctx as unknown as DeliveryContext);
          await changed?.handler(ctx as never, change as never);
        },
      };
      webhooks.push(spec as unknown as AnyWebhook);
    }
    jobs[job] = {
      id: job,
      every: "hour",
      concurrency: "one-per-job",
      uses: [...RECONCILE_USES, ...(reconciled?.uses ?? [])],
      async run(ctx) {
        const result = await reconcileProjection(projection, ctx as unknown as ReconcileContext);
        await reconciled?.handler(ctx as never, result);
        return result;
      },
    };
  }
  return {
    webhooks: Array.isArray(own.webhooks)
      ? [...(own.webhooks as readonly AnyWebhook[]), ...webhooks]
      : {
          ...(own.webhooks as Readonly<Record<string, AnyWebhook>> | undefined),
          ...Object.fromEntries(webhooks.map((spec) => [spec.id, spec])),
        },
    jobs: { ...own.jobs, ...jobs },
  };
}
