import {
  sql,
  type SqlDatabase,
  type SqlStatement,
} from "@apet97/clockify-addon-sdk/stores/sql";
import { policy } from "@apet97/clockify115-sdk/behavior";
import {
  entryLacks,
  type RequiredEntryField,
} from "@apet97/clockify115-sdk/timer";

/** A list read can trail a webhook. For this long after a webhook reports an entry, the report wins over a backfill read. */
export const WEBHOOK_PRECEDENCE_MS = policy.addon.auditPrecedence;

export interface AuditedEntry {
  readonly id: string;
  readonly userId: string;
  readonly description?: unknown;
  readonly projectId?: unknown;
  readonly taskId?: unknown;
  readonly tagIds?: unknown;
  readonly timeInterval: { readonly start?: string; readonly end?: unknown };
}

/** How the add-on learned the state of an entry. */
export type Observation =
  | { readonly kind: "reported"; readonly at: number }
  | { readonly kind: "deleted"; readonly at: number }
  | { readonly kind: "listed"; readonly startedAt: number };

/** The store of an installation. The spec declares a SQL store, so the runtime always supplies one. */
export function database(db: SqlDatabase | undefined): SqlDatabase {
  if (!db) throw new Error("The add-on runs only with its SQL store.");
  return db;
}

const upsert =
  "INSERT INTO audited_entries (workspace_id, entry_id, user_id, description, started, lacks, source, observed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (workspace_id, entry_id) DO UPDATE SET user_id = excluded.user_id, description = excluded.description, started = excluded.started, lacks = excluded.lacks, source = excluded.source, observed_at = excluded.observed_at";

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
  if (seen.kind !== "listed") return sql(upsert, row("webhook", seen.at));
  const reportedBefore = seen.startedAt - WEBHOOK_PRECEDENCE_MS;
  return lacks
    ? sql(
        `${upsert} WHERE audited_entries.source = 'backfill' OR audited_entries.observed_at < ?`,
        [...row("backfill", seen.startedAt), reportedBefore],
      )
    : sql(
        "DELETE FROM audited_entries WHERE workspace_id = ? AND entry_id = ? AND (source = 'backfill' OR observed_at < ?)",
        [workspaceId, entry.id, reportedBefore],
      );
}

/** Remove reports of entries that lack nothing once no backfill read can trail them. */
export function pruneReports(workspaceId: string, now: number): SqlStatement {
  return sql(
    "DELETE FROM audited_entries WHERE workspace_id = ? AND lacks = '' AND observed_at < ?",
    [workspaceId, now - WEBHOOK_PRECEDENCE_MS],
  );
}
