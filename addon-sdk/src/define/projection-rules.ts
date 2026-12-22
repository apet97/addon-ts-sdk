/**
 * The pure rules of a projection of time entries: how a Clockify record becomes a row, and what one observation
 * writes over the stored row. Nothing here calls Clockify or the database. See docs/maintainers/projections.md.
 */

/** The columns a projection can keep besides the entry's ID, user, start and end. */
export const PROJECTION_FIELDS = ["projectId", "taskId", "billable", "description"] as const;
export type ProjectionField = (typeof PROJECTION_FIELDS)[number];

export interface ProjectionFieldValues {
  /** The entry's project, or null without one. */
  readonly projectId: string | null;
  /** The entry's task, or null without one. */
  readonly taskId: string | null;
  readonly billable: boolean;
  /** The description, or "" without one. */
  readonly description: string;
}

/** One time entry as a projection keeps it, with the declared fields `F`. */
export type ProjectedEntry<F extends ProjectionField = never> = {
  readonly id: string;
  readonly userId: string;
  /** When the entry started, in epoch milliseconds. */
  readonly startedAt: number;
  /** When the entry ended, in epoch milliseconds, or null while its timer runs. */
  readonly endedAt: number | null;
} & { readonly [K in F]: ProjectionFieldValues[K] };

/** A row with any of the declared fields: the shape the rules work on. */
export type EntryRow = ProjectedEntry & Partial<ProjectionFieldValues>;

/** Which entries a projection keeps at one moment. */
export interface ProjectionScope {
  /** Keep a running timer. Without it, only finished entries. */
  readonly running: boolean;
  /** Keep entries that started at or after this instant, in epoch milliseconds. */
  readonly from?: number;
}

/** What the table holds for one entry: a row or a tombstone, and when the read that gave it started. */
export type StoredEntry =
  | { readonly at: number; readonly gone: false; readonly row: EntryRow }
  | { readonly at: number; readonly gone: true };

/** What one read of Clockify said about an entry, and when that read started. */
export type Observation =
  | { readonly at: number; readonly kind: "present"; readonly row: EntryRow }
  | { readonly at: number; readonly kind: "absent" };

/** What to write for one observation. `seen` moves only the time of the stored row or tombstone, which is still right. */
export type ProjectionWrite =
  | { readonly kind: "keep" }
  | { readonly kind: "seen"; readonly at: number }
  | { readonly kind: "put"; readonly at: number; readonly row: EntryRow }
  | { readonly kind: "tombstone"; readonly at: number };

function instant(value: unknown, what: string): number {
  const ms = typeof value === "string" ? Date.parse(value) : Number.NaN;
  if (!Number.isFinite(ms)) throw new TypeError(`A time entry lacks its ${what}.`);
  return ms;
}

/** Parse a time entry that `timeEntries.get` or a list returned. Throws a TypeError for a record without ID, user or start. */
export function entryRow(entry: unknown, fields: readonly ProjectionField[]): EntryRow {
  const record = (entry ?? {}) as {
    readonly id?: unknown;
    readonly userId?: unknown;
    readonly projectId?: unknown;
    readonly taskId?: unknown;
    readonly billable?: unknown;
    readonly description?: unknown;
    readonly timeInterval?: { readonly start?: unknown; readonly end?: unknown } | null;
  };
  const { id, userId } = record;
  if (typeof id !== "string" || !id || typeof userId !== "string" || !userId)
    throw new TypeError("A time entry lacks its ID or user.");
  const end = record.timeInterval?.end;
  const text = (value: unknown) => (typeof value === "string" && value ? value : null);
  const values: ProjectionFieldValues = {
    projectId: text(record.projectId),
    taskId: text(record.taskId),
    billable: record.billable === true,
    description: text(record.description) ?? "",
  };
  return {
    id,
    userId,
    startedAt: instant(record.timeInterval?.start, "start"),
    endedAt: end === null || end === undefined ? null : instant(end, "end"),
    ...Object.fromEntries(fields.map((field) => [field, values[field]])),
  };
}

export function inScope(row: EntryRow, scope: ProjectionScope): boolean {
  return (
    (scope.running || row.endedAt !== null) &&
    (scope.from === undefined || row.startedAt >= scope.from)
  );
}

/** Two rows parsed with the same fields hold the same values. */
export function sameRow(a: EntryRow, b: EntryRow): boolean {
  return (Object.keys(a) as (keyof EntryRow)[]).every((key) => a[key] === b[key]);
}

/** What a webhook delivery learned: the entry it read, that the entry is deleted, or that Clockify refused the read. */
export type DeliveryRead = EntryRow | "deleted" | "refused";

/**
 * What a webhook delivery says about its entry. A refused read says nothing, so the result is undefined: Clockify
 * also refuses the read of an entry it has just created, so a refusal does not prove a delete.
 */
export function observe(
  read: DeliveryRead,
  scope: ProjectionScope,
  at: number,
): Observation | undefined {
  if (read === "refused") return undefined;
  return read !== "deleted" && inScope(read, scope)
    ? { at, kind: "present", row: read }
    : { at, kind: "absent" };
}

/**
 * The one rule for every write. An observation that is older than the stored one changes nothing, so a late read
 * never replaces a newer one and a tombstone keeps a deleted entry from coming back. A newer one that finds the stored
 * state right moves its time, so that a read between the two cannot replace it.
 */
export function decide(stored: StoredEntry | undefined, seen: Observation): ProjectionWrite {
  if (stored && seen.at < stored.at) return { kind: "keep" };
  const right =
    stored &&
    (seen.kind === "present" ? !stored.gone && sameRow(stored.row, seen.row) : stored.gone);
  if (right) return seen.at === stored.at ? { kind: "keep" } : { kind: "seen", at: seen.at };
  return seen.kind === "present"
    ? { kind: "put", at: seen.at, row: seen.row }
    : { kind: "tombstone", at: seen.at };
}
