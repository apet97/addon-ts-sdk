import type { WebhookEventName } from "@apet97/clockify115-sdk/webhook-events";
import type { ClockifySchemaVersion } from "../clockify/clockify-manifest";
import type { FencedAtomic } from "../jobs/fence";
import {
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
import type { WebhookContext, Webhook } from "./handlers";
import type { AddonJobContext, JobDefinition } from "./jobs";
import type { Uses } from "./policy";
import {
  decide,
  entryRow,
  inScope,
  observe,
  PROJECTION_FIELDS,
  type DeliveryRead,
  type EntryRow,
  type ProjectedEntry,
  type ProjectionField,
  type ProjectionFieldValues,
  type ProjectionScope,
  type ProjectionWrite,
  type StoredEntry,
} from "./projection-rules";
import { listAll } from "./reports";
import type { Values } from "./settings";

/** The deliveries that tell a time-entry projection to read one entry again. */
export const PROJECTION_EVENTS = [
  "NEW_TIME_ENTRY",
  "NEW_TIMER_STARTED",
  "TIMER_STOPPED",
  "TIME_ENTRY_UPDATED",
  "TIME_ENTRY_DELETED",
  "TIME_ENTRY_RESTORED",
] as const satisfies readonly WebhookEventName[];
export type ProjectionEvent = (typeof PROJECTION_EVENTS)[number];
/** The manifest schemas without the restore event. The hourly job stores a restored entry there. */
const WITHOUT_RESTORE: readonly ClockifySchemaVersion[] = ["1.2", "1.3", "1.4"];

const DAY_MS = 86_400_000;
/** The operations that a delivery and the reconcile job of a time-entry projection call. */
const DELIVERY_USES = ["timeEntries.get"] as const satisfies readonly Uses[];
const RECONCILE_USES = ["users.list", "timeEntries.listForUser"] as const satisfies readonly Uses[];
/** How often a delivery reads and decides again when another writer changed the row first. */
const WRITE_ATTEMPTS = 3;
/** Statements in one reconcile transaction. */
const BATCH = 50;
const NAME = /^[a-z][a-z0-9_]{0,47}$/;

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
function tableStatements(projection: DeclaredProjection): string[] {
  const { name } = projection;
  const fields = projection.fields.map(
    (field) => `${COLUMNS[field].name} ${COLUMNS[field].type}, `,
  );
  return [
    `CREATE TABLE ${name} (workspace_id TEXT NOT NULL, id TEXT NOT NULL, user_id TEXT NOT NULL, started_at BIGINT NOT NULL, ended_at BIGINT, ${fields.join("")}observed_at BIGINT NOT NULL, gone INTEGER NOT NULL, PRIMARY KEY (workspace_id, id))`,
    `CREATE INDEX ${name}_by_user ON ${name} (workspace_id, user_id)`,
    `CREATE INDEX ${name}_by_start ON ${name} (workspace_id, started_at)`,
  ];
}

/** Create each projection's table once. It runs before the add-on's own migrations, so they can add an index. */
export async function migrateProjections(
  db: SqlDatabase | undefined,
  key: string,
  projections: readonly DeclaredProjection[] = [],
  now?: () => number,
): Promise<void> {
  for (const projection of projections)
    await migrate(database(db), {
      namespace: `addon:${key}:projection:${projection.name}`,
      migrations: [{ version: 1, statements: tableStatements(projection) }],
      now,
    });
}

/**
 * The statement that applies one decision. It changes the row only while the row is still what the decision read
 * (`stored`), and returns the ID when it did.
 */
function writeStatement(
  projection: DeclaredProjection,
  workspaceId: string,
  id: string,
  stored: StoredEntry | undefined,
  write: Exclude<ProjectionWrite, { kind: "keep" }>,
): SqlStatement {
  const { name } = projection;
  const columns = valueColumns(projection);
  const key = [workspaceId, id];
  if (!stored) {
    const values =
      write.kind === "put"
        ? rowValues(projection, write.row)
        : ["", 0, null, ...projection.fields.map((field) => COLUMNS[field].empty)];
    return sql(
      `INSERT INTO ${name} (workspace_id, id, ${columns.join(", ")}, observed_at, gone) VALUES (${columns.map(() => "?, ").join("")}?, ?, ?, ?) ON CONFLICT (workspace_id, id) DO NOTHING RETURNING id`,
      [...key, ...values, write.at, write.kind === "put" ? 0 : 1],
    );
  }
  const unchanged = [...key, stored.at, stored.gone ? 1 : 0];
  const where = "WHERE workspace_id = ? AND id = ? AND observed_at = ? AND gone = ? RETURNING id";
  return write.kind === "put"
    ? sql(
        `UPDATE ${name} SET ${columns.map((column) => `${column} = ?, `).join("")}observed_at = ?, gone = 0 ${where}`,
        [...rowValues(projection, write.row), write.at, ...unchanged],
      )
    : sql(`UPDATE ${name} SET observed_at = ?, gone = 1 ${where}`, [write.at, ...unchanged]);
}

const selectStored = (projection: DeclaredProjection) =>
  `SELECT id, ${valueColumns(projection).join(", ")}, observed_at, gone FROM ${projection.name}`;

// The functions below take the context and not its client. scripts/generate-helper-operations.mjs reads a call on a
// client parameter as a helper's own call, and would list defineAddon as a helper that calls Clockify.
interface DeliveryContext extends ProjectionReader {
  /** The add-on's clock. It orders observations and bounds `since`. */
  now(): number;
  readonly clockify: {
    readonly timeEntries: { get(request: { timeEntryId: string }): PromiseLike<unknown> };
  };
}
type Page<Item> = PromiseLike<readonly Item[]>;
interface ReconcileContext extends ProjectionReader {
  /** The add-on's clock. It orders observations and bounds `since`. */
  now(): number;
  readonly clockify: {
    readonly users: { list(request: never): Page<{ readonly id: string }> };
    readonly timeEntries: { listForUser(request: never): Page<unknown> };
  };
  readonly fencedAtomic: FencedAtomic;
  progress(report: { readonly done: number; readonly total: number }): Promise<void>;
}

/**
 * What a delivery learns about its entry. A delete is taken from the event, without a read: no recording shows what
 * Clockify answers for a deleted entry. Another event reads the entry as it is now. A failure that a later attempt
 * can pass is thrown, so that Clockify sends the delivery again.
 */
async function readEntry(
  projection: DeclaredProjection,
  ctx: DeliveryContext,
  event: string,
  id: string,
): Promise<DeliveryRead> {
  if (event === "TIME_ENTRY_DELETED") return "deleted";
  let entry: unknown;
  try {
    entry = await ctx.clockify.timeEntries.get({ timeEntryId: id });
  } catch (error) {
    // The optional peer loads here, not at import, so `/define` starts without it.
    const { classifyClockifyError } = await import("@apet97/clockify115-sdk/errors");
    if (classifyClockifyError(error)?.retryable === false) return "refused";
    throw error;
  }
  return entryRow(entry, projection.fields);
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

/**
 * Apply one webhook delivery: learn what it says about the entry, decide against the stored row and write the
 * decision. Returns the stored row before and after.
 */
export async function applyDelivery(
  projection: DeclaredProjection,
  ctx: DeliveryContext,
  event: string,
  id: string,
): Promise<ProjectionChange<ProjectionField>> {
  const db = database(ctx.db);
  const at = ctx.now();
  const read = await readEntry(projection, ctx, event, id);
  const seen = observe(read, scopeAt(projection, at), at);
  const select = sql(`${selectStored(projection)} WHERE workspace_id = ? AND id = ?`, [
    ctx.workspaceId,
    id,
  ]);
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
    const found = (await db.run(select)).at(0);
    const stored = found && readStored(projection, found);
    const before = live(stored) as ProjectedEntry<ProjectionField> | undefined;
    const write: ProjectionWrite = seen ? decide(stored, seen) : { kind: "keep" };
    if (write.kind === "keep") return { before, after: before };
    const written = await db.run(writeStatement(projection, ctx.workspaceId, id, stored, write));
    if (written.length)
      return {
        before,
        after: write.kind === "put" ? (write.row as ProjectedEntry<ProjectionField>) : undefined,
      };
  }
  throw new Error(
    `Projection ${projection.name}: entry ${id} changed ${WRITE_ATTEMPTS} times while a delivery was applied.`,
  );
}

async function listEntries(
  projection: DeclaredProjection,
  ctx: ReconcileContext,
  userId: string,
  scope: ProjectionScope,
): Promise<Map<string, EntryRow>> {
  const list = (sent: { userId: string; start?: string }) =>
    ctx.clockify.timeEntries.listForUser(sent as never);
  let request: { userId: string; start?: string } = { userId };
  if (scope.from !== undefined) {
    // Clockify reads the bound in the installing user's time zone, so the peer widens it; `inScope` cuts exactly.
    const { entryListBounds } = await import("@apet97/clockify115-sdk/dates");
    const from = new Date(scope.from).toISOString();
    request = { userId, start: entryListBounds({ start: from, end: from }).start };
  }
  const listed = new Map<string, EntryRow>();
  for (const entry of await listAll(list, request)) {
    const row = entryRow(entry, projection.fields);
    if (inScope(row, scope)) listed.set(row.id, row);
  }
  return listed;
}

/**
 * Make the table equal to Clockify's entries, one user at a time. A user's rows change only after that user's whole
 * list arrived: a failed or partial page throws first. Every write commits only while the run owns its job.
 */
export async function reconcileProjection(
  projection: DeclaredProjection,
  ctx: ReconcileContext,
): Promise<ProjectionReconciled> {
  const db = database(ctx.db);
  const { workspaceId } = ctx;
  const startedAt = ctx.now();
  const users = await listAll(
    (sent: { status: string; "include-roles": boolean }) => ctx.clockify.users.list(sent as never),
    { status: "ALL", "include-roles": false },
  );
  let listedEntries = 0;
  let corrected = 0;
  for (const [index, { id: userId }] of users.entries()) {
    const at = ctx.now();
    const listed = await listEntries(projection, ctx, userId, scopeAt(projection, at));
    // A tombstone stored without a row has no user, and neither has a row that an add-on's migration copied without
    // one. Each user's pass also reads those: a listed entry replaces one.
    const rows = await db.run(
      sql(`${selectStored(projection)} WHERE workspace_id = ? AND user_id IN (?, '')`, [
        workspaceId,
        userId,
      ]),
    );
    const stored = new Map(rows.map((row) => [sqlText(row.id, "id"), readStored(projection, row)]));
    const statements: SqlStatement[] = [];
    for (const id of new Set([...listed.keys(), ...stored.keys()])) {
      const row = listed.get(id);
      const kept = stored.get(id);
      // The list of another user can still have it.
      if (!row && live(kept)?.userId === "") continue;
      const write = decide(kept, row ? { at, kind: "present", row } : { at, kind: "absent" });
      if (write.kind !== "keep")
        statements.push(writeStatement(projection, workspaceId, id, kept, write));
    }
    for (let next = 0; next < statements.length; next += BATCH)
      corrected += (await ctx.fencedAtomic(statements.slice(next, next + BATCH))).flat().length;
    listedEntries += listed.size;
    await ctx.progress({ done: index + 1, total: users.length });
  }
  // Every list of this run started after `startedAt`, so no list of this run can bring an older tombstone's entry back.
  const { from } = scopeAt(projection, startedAt);
  const [unlisted] = await ctx.fencedAtomic([
    // No user's list had these rows.
    sql(
      `DELETE FROM ${projection.name} WHERE workspace_id = ? AND user_id = '' AND gone = 0 AND observed_at < ? RETURNING id`,
      [workspaceId, startedAt],
    ),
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
  ]);
  return {
    users: users.length,
    entries: listedEntries,
    corrected: corrected + unlisted!.length,
  };
}

async function readRows(
  projection: DeclaredProjection,
  ctx: ProjectionReader,
  filter: ProjectionFilter<ProjectionField> = {},
): Promise<EntryRow[]> {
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
  for (const [field, wanted] of Object.entries(filter.where ?? {})) {
    const column =
      field === "userId"
        ? "user_id"
        : projection.fields.includes(field as ProjectionField) &&
          COLUMNS[field as ProjectionField].name;
    if (!column) throw new TypeError(`Projection ${projection.name} does not keep ${field}.`);
    const values = (Array.isArray(wanted) ? wanted : [wanted]) as (string | boolean | null)[];
    const given = values.filter((value) => value !== null);
    const either = [
      ...(given.length ? [`${column} IN (${given.map(() => "?").join(", ")})`] : []),
      ...(given.length < values.length ? [`${column} IS NULL`] : []),
    ];
    if (!either.length) return [];
    conditions.push(`(${either.join(" OR ")})`);
    params.push(...given.map(sqlValue));
  }
  const rows = await database(ctx.db).run(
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
    uses: [...DELIVERY_USES, ...RECONCILE_USES],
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
 * The handlers that withProjections made. A compiled definition holds them beside its projections, and it can be
 * defined again, for example with another store or with the migrations of an earlier release.
 */
const made = new WeakSet<object>();

/** The collection without the webhooks that an earlier definition got from its projections. */
function ownWebhooks(webhooks: Collection<AnyWebhook> | undefined) {
  if (Array.isArray(webhooks))
    return (webhooks as readonly AnyWebhook[]).filter(({ handler }) => !made.has(handler));
  return Object.fromEntries(
    Object.entries((webhooks ?? {}) as Readonly<Record<string, AnyWebhook>>).filter(
      ([, { handler }]) => !made.has(handler),
    ),
  );
}

/**
 * Add what each projection needs to the add-on's own webhooks and jobs: one subscription for each event, on its own
 * path, and one hourly job.
 */
export function withProjections(
  projections: readonly DeclaredProjection[] | undefined,
  given: {
    readonly webhooks?: Collection<AnyWebhook>;
    readonly jobs?: Readonly<Record<string, AnyJob>>;
  },
  schemaVersion: ClockifySchemaVersion | undefined,
): { webhooks?: Collection<AnyWebhook>; jobs?: Readonly<Record<string, AnyJob>> } {
  if (projections === undefined) return given;
  if (!Array.isArray(projections))
    throw new AddonDefinitionError("Declare projections as a list of defineProjection results.");
  if (projections.length > 1)
    throw new AddonDefinitionError(
      "Declare one projection. This version keeps one copy of the time entries.",
    );
  const own = {
    webhooks: ownWebhooks(given.webhooks),
    jobs: Object.fromEntries(
      Object.entries(given.jobs ?? {}).filter(([, { run }]) => !(run && made.has(run))),
    ),
  };
  const webhooks: AnyWebhook[] = [];
  const jobs: Record<string, AnyJob> = {};
  for (const projection of projections as readonly DeclaredProjection[]) {
    if (typeof projection.job !== "string" || !Array.isArray(projection.fields))
      throw new AddonDefinitionError("Make each projection with defineProjection.");
    const { name, job, changed, reconciled } = projection;
    const taken = entries(own.webhooks)
      .flatMap(([, spec]) => spec.events)
      .find((event) => (PROJECTION_EVENTS as readonly string[]).includes(event));
    if (taken !== undefined)
      throw new AddonDefinitionError(
        `Projection ${name} receives ${taken}. Remove the webhook on it and react in the projection's changed handler.`,
      );
    if (Object.hasOwn(own.jobs, job))
      throw new AddonDefinitionError(`Projection ${name} owns the job ${job}. Rename the other.`);
    for (const event of PROJECTION_EVENTS) {
      if (
        event === "TIME_ENTRY_RESTORED" &&
        schemaVersion &&
        WITHOUT_RESTORE.includes(schemaVersion)
      )
        continue;
      const spec: Webhook<ProjectionEvent, Uses, Values> = {
        id: `${job}.${event}`,
        events: event,
        path: `/projections/${name}/${slug(event)}`,
        uses: [...DELIVERY_USES, ...(changed?.uses ?? [])],
        async handler(ctx) {
          const change = await applyDelivery(
            projection,
            ctx as unknown as DeliveryContext,
            ctx.event,
            ctx.payload.id,
          );
          await changed?.handler(ctx as never, change as never);
        },
      };
      made.add(spec.handler);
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
    made.add(jobs[job].run!);
  }
  return {
    webhooks: Array.isArray(own.webhooks)
      ? [...own.webhooks, ...webhooks]
      : {
          ...own.webhooks,
          ...Object.fromEntries(webhooks.map((spec) => [spec.id, spec])),
        },
    jobs: { ...own.jobs, ...jobs },
  };
}
