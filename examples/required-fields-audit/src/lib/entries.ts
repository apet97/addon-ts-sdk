import { isClockifyNotFound } from "@apet97/clockify-addon-sdk/clockify115";
import {
  sql,
  sqlText,
  type SqlDatabase,
  type SqlStatement,
} from "@apet97/clockify-addon-sdk/stores/sql";
import { policy } from "@apet97/clockify115-sdk/behavior";
import {
  entryLacks,
  type RequiredEntryField,
} from "@apet97/clockify115-sdk/timer";

/** A list read can trail a webhook. For this long after a webhook reports an entry, the report wins over a backfill read. */
const WEBHOOK_PRECEDENCE_MS = policy.addon.auditPrecedence;
/** Clockify sends a refused delivery again for up to 24 hours. A deletion is remembered for as long. */
const REDELIVERY_MS = 86_400_000;

export interface AuditedEntry {
  readonly id: string;
  readonly userId: string;
  readonly description?: unknown;
  readonly projectId?: unknown;
  readonly taskId?: unknown;
  readonly tagIds?: unknown;
  readonly timeInterval: { readonly start?: string; readonly end?: unknown };
}

/** How the add-on learned the state of an entry. `at` is the time before the read, so that a later observation wins. */
export type Observation =
  | { readonly kind: "reported"; readonly at: number }
  /** Only the delivery describes the entry, because Clockify does not return it. What is already known wins. */
  | { readonly kind: "unread"; readonly at: number }
  | { readonly kind: "deleted"; readonly at: number }
  | { readonly kind: "listed"; readonly startedAt: number };

/** The store of an installation. The spec declares a SQL store, so the runtime always supplies one. */
export function database(db: SqlDatabase | undefined): SqlDatabase {
  if (!db) throw new Error("The add-on runs only with its SQL store.");
  return db;
}

/** The entry that `get` reads for a delivery, or undefined when Clockify does not have it or does not show it yet. */
export async function readEntry(
  get: () => Promise<Partial<AuditedEntry> | undefined>,
  reported: AuditedEntry,
): Promise<AuditedEntry | undefined> {
  try {
    const entry = await get();
    if (!entry) return undefined;
    return {
      ...entry,
      id: reported.id,
      userId: entry.userId ?? reported.userId,
      timeInterval: entry.timeInterval ?? reported.timeInterval,
    };
  } catch (error) {
    if (await isClockifyNotFound(error)) return undefined;
    throw error;
  }
}

/** The entry as a delivery describes it. A delivery holds the tags and the task as objects, not `tagIds` and `taskId`. */
export function described(
  payload: AuditedEntry & {
    readonly tags?: readonly { readonly id?: string }[] | null;
    readonly task?: { readonly id?: string } | null;
  },
): AuditedEntry {
  return {
    ...payload,
    taskId: payload.task?.id,
    tagIds: payload.tags?.map(({ id }) => id),
  };
}

const insert =
  "INSERT INTO audited_entries (workspace_id, entry_id, user_id, description, started, lacks, source, observed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (workspace_id, entry_id)";
const upsert = `${insert} DO UPDATE SET user_id = excluded.user_id, description = excluded.description, started = excluded.started, lacks = excluded.lacks, source = excluded.source, observed_at = excluded.observed_at`;

/** Record the required fields an entry lacks. A deleted entry, a running timer and a complete entry lack none. */
export function recordEntry(
  workspaceId: string,
  required: readonly RequiredEntryField[],
  entry: AuditedEntry,
  seen: Observation,
): SqlStatement {
  const lacks =
    seen.kind !== "deleted" && entry.timeInterval.end
      ? entryLacks(required, entry).join(", ")
      : "";
  const row = (source: "webhook" | "backfill", at: number) => [
    workspaceId,
    entry.id,
    entry.userId,
    typeof entry.description === "string" ? entry.description : "",
    entry.timeInterval.start ?? "",
    lacks,
    source,
    at,
  ];
  if (seen.kind === "unread")
    return sql(`${insert} DO NOTHING`, row("webhook", seen.at));
  if (seen.kind !== "listed")
    return sql(
      `${upsert} WHERE audited_entries.source = 'backfill' OR audited_entries.observed_at <= excluded.observed_at`,
      row("webhook", seen.at),
    );
  // An entry that lacks nothing leaves the list and keeps its row: a repeat of its last delivery can still follow.
  const reportedBefore = seen.startedAt - WEBHOOK_PRECEDENCE_MS;
  return lacks
    ? sql(
        `${upsert} WHERE audited_entries.source = 'backfill' OR audited_entries.observed_at < ?`,
        [...row("backfill", seen.startedAt), reportedBefore],
      )
    : sql(
        "UPDATE audited_entries SET lacks = '' WHERE workspace_id = ? AND entry_id = ? AND (source = 'backfill' OR observed_at < ?)",
        [workspaceId, entry.id, reportedBefore],
      );
}

const outdated =
  "((source = 'backfill' AND observed_at < ?) OR observed_at < ?)";

/** The rows in the window that a list of a user's entries did not have. The list can miss an entry that still exists. */
export async function unlisted(
  db: SqlDatabase,
  workspaceId: string,
  userId: string,
  window: { readonly start: string; readonly end: string },
  startedAt: number,
): Promise<AuditedEntry[]> {
  // Clockify's starts have whole seconds, so compare with whole seconds inside the window.
  const second = (instant: string) => `${instant.slice(0, 19)}Z`;
  const rows = await db.run(
    sql(
      `SELECT entry_id, started FROM audited_entries WHERE workspace_id = ? AND user_id = ? AND lacks <> '' AND started > ? AND started < ? AND ${outdated}`,
      [
        workspaceId,
        userId,
        second(window.start),
        second(window.end),
        startedAt,
        startedAt - WEBHOOK_PRECEDENCE_MS,
      ],
    ),
  );
  return rows.map((row) => ({
    id: sqlText(row.entry_id, "entry_id"),
    userId,
    timeInterval: { start: sqlText(row.started, "started") },
  }));
}

/**
 * Take an entry that Clockify does not have off the list, unless a webhook reported the entry since. Its row stays, so
 * that a repeat of its last delivery does not count or list it again.
 */
export function forget(
  workspaceId: string,
  entryId: string,
  startedAt: number,
): SqlStatement {
  return sql(
    `UPDATE audited_entries SET lacks = '' WHERE workspace_id = ? AND entry_id = ? AND ${outdated}`,
    [workspaceId, entryId, startedAt, startedAt - WEBHOOK_PRECEDENCE_MS],
  );
}

/** The rows that lack a field of `required`: a stored field that the workspace no longer requires does not count. */
export function lacksAny(required: readonly RequiredEntryField[]): string {
  return required.length
    ? `(${required.map((field) => `lacks LIKE '%${field}%'`).join(" OR ")})`
    : "1 = 0";
}

/** Remove reports of entries that lack nothing once no repeated delivery can follow them. */
export function pruneReports(workspaceId: string, now: number): SqlStatement {
  return sql(
    "DELETE FROM audited_entries WHERE workspace_id = ? AND lacks = '' AND observed_at < ?",
    [workspaceId, now - REDELIVERY_MS],
  );
}
