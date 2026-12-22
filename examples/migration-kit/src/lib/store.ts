import type {
  DataItem,
  JsonValue,
  WorkspaceData,
} from "@apet97/clockify-addon-sdk/define";
import type {
  SourceEntry,
  SourceKind,
  SourcePerson,
  SourceProject,
  SourceSkip,
  SourceSnapshot,
} from "./source.js";
import { digest } from "./source.js";

const CHUNK = 1_000;
const MAX_SKIPS_KEPT = 1_000;

/** Which Clockify member each source person maps to, and which project each source project maps to. */
export interface Mapping {
  readonly revision: number;
  /** A Clockify user ID, or "skip". */
  readonly people: Readonly<Record<string, string>>;
  /** A Clockify project ID, or "create". */
  readonly projects: Readonly<Record<string, string>>;
}

export interface Blocker {
  readonly code: string;
  readonly message: string;
}

export interface PreviewSummary {
  readonly digest: string;
  readonly at: number;
  readonly write: number;
  readonly writtenEarlier: number;
  readonly changedSinceImport: number;
  readonly skipped: number;
  /** The skipped rows that no import wrote as the source has them, at most MAX_LEFT_OUT_KEPT. */
  readonly leftOut?: readonly SourceSkip[];
  readonly blockers: readonly Blocker[];
  readonly createProjects: readonly string[];
  readonly rateStreams: number;
}

export interface Totals {
  readonly seconds: number;
  readonly billableCents: number;
}

export interface Issue {
  readonly sourceId: string;
  readonly field: string;
  readonly expected?: string;
  readonly actual?: string;
}

export interface Reconciliation {
  readonly status: "passed" | "failed";
  readonly at: number;
  readonly compared: number;
  readonly refused: number;
  readonly missing: number;
  readonly ratesNotShown: number;
  /** Rows not written because an earlier import wrote another row under their ID. */
  readonly changedSinceImport?: number;
  readonly expected: Totals;
  readonly actual: Totals;
  readonly issueCount: number;
  readonly issues: readonly Issue[];
}

export type MemberRates = {
  readonly hourlyCents: number | null;
  readonly costCents: number | null;
};

/** The one member whose rates in a project are those of the import now, for the rows that it writes. */
export interface LentRates {
  readonly projectId: string;
  readonly userId: string;
  /** The person and the project, as the source names them. */
  readonly who: string;
  /** From when the rates of the import count. The time that the member logged before keeps its rate. */
  readonly since: string;
  /**
   * What the import sent last, and before that: a process can die before the last rates arrive. Null is a rate that the
   * import did not send.
   */
  readonly sent: readonly MemberRates[];
  /** What the member gets back. */
  readonly back: MemberRates;
}

export type MigrationStatus =
  | "read"
  | "previewed"
  | "importing"
  | "stopped"
  | "imported"
  | "reconciling"
  | "checked";

export interface Migration {
  readonly id: string;
  readonly source: SourceKind;
  readonly accountId: string;
  readonly createdAt: number;
  readonly snapshotHash: string;
  readonly chunks: number;
  readonly status: MigrationStatus;
  readonly mapping: Mapping;
  /** Set when the first import starts. A locked mapping cannot change. */
  readonly locked: boolean;
  readonly preview?: PreviewSummary;
  /** Set while a member has rates of the import, so that another process can give the own ones back. */
  readonly lent?: LentRates;
  /** The members, each with the project, whose rate somebody changed during the import. The import left it. */
  readonly ratesLeft?: readonly string[];
  /** How often an admin started the import. Each start sends the rows again that Clockify refused before. */
  readonly starts?: number;
  readonly importedAt?: number;
  readonly stop?: { readonly code: string; readonly message: string };
  readonly report?: Reconciliation;
}

export interface SnapshotMeta {
  readonly source: SourceKind;
  readonly accountId: string;
  readonly people: readonly SourcePerson[];
  readonly projects: readonly SourceProject[];
  readonly skipped: readonly SourceSkip[];
  readonly skippedCount: number;
  readonly chunks: number;
}

const MIGRATION = "migration";
const CLOSED = "closed";
const SNAPSHOT = "snapshot";
const OPEN = "open";

export function json(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

export async function openMigration(
  storage: WorkspaceData,
): Promise<DataItem<Migration> | undefined> {
  return storage.get<Migration>(MIGRATION, OPEN);
}

/** Thrown when another request changed the migration first. */
export class MigrationChanged extends Error {}

/** Write the open migration if nobody changed it since `revision` (0 creates it). */
export async function saveMigration(
  storage: WorkspaceData,
  migration: Migration,
  revision: number,
): Promise<number> {
  const written = await storage.put(MIGRATION, OPEN, json(migration), {
    expectedRevision: revision,
  });
  if (!written.ok) throw new MigrationChanged();
  return written.revision;
}

/** Change the open migration with `change`, retrying when another writer came first. */
export async function updateMigration(
  storage: WorkspaceData,
  change: (migration: Migration) => Migration | undefined,
): Promise<Migration | undefined> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const item = await openMigration(storage);
    if (!item) return undefined;
    const next = change(item.value);
    if (!next) return item.value;
    try {
      await saveMigration(storage, next, item.revision);
      return next;
    } catch (error) {
      if (!(error instanceof MigrationChanged)) throw error;
    }
  }
  throw new MigrationChanged();
}

/** Store a snapshot in chunks below the storage value limit. */
export async function storeSnapshot(
  storage: WorkspaceData,
  id: string,
  snapshot: SourceSnapshot,
): Promise<{ chunks: number; hash: string }> {
  const chunks = Math.ceil(snapshot.entries.length / CHUNK);
  for (let chunk = 0; chunk < chunks; chunk++)
    await storage.put(
      SNAPSHOT,
      `${id}/${String(chunk).padStart(5, "0")}`,
      json(snapshot.entries.slice(chunk * CHUNK, (chunk + 1) * CHUNK)),
    );
  const meta: SnapshotMeta = {
    source: snapshot.source,
    accountId: snapshot.accountId,
    people: snapshot.people,
    projects: snapshot.projects,
    skipped: snapshot.skipped.slice(0, MAX_SKIPS_KEPT),
    skippedCount: snapshot.skipped.length,
    chunks,
  };
  await storage.put(SNAPSHOT, `${id}/meta`, json(meta));
  return { chunks, hash: digest(snapshot) };
}

export async function snapshotMeta(
  storage: WorkspaceData,
  id: string,
): Promise<SnapshotMeta> {
  const meta = await storage.get<SnapshotMeta>(SNAPSHOT, `${id}/meta`);
  if (!meta) throw new Error("The migration has no source snapshot.");
  return meta.value;
}

export async function snapshotEntries(
  storage: WorkspaceData,
  id: string,
  chunks: number,
): Promise<SourceEntry[]> {
  const entries: SourceEntry[] = [];
  for (let chunk = 0; chunk < chunks; chunk++) {
    const item = await storage.get<SourceEntry[]>(
      SNAPSHOT,
      `${id}/${String(chunk).padStart(5, "0")}`,
    );
    if (!item) throw new Error("A part of the source snapshot is missing.");
    entries.push(...item.value);
  }
  return entries;
}

/** Close the open migration: keep a summary and delete its snapshot. Row outcomes stay until uninstall. */
export async function closeMigration(
  storage: WorkspaceData,
  item: DataItem<Migration>,
  reason: string,
): Promise<boolean> {
  const { id, source, accountId, createdAt, status, report } = item.value;
  if (
    !(await storage.delete(MIGRATION, OPEN, {
      expectedRevision: item.revision,
    }))
  )
    return false;
  await storage.put(
    CLOSED,
    id,
    json({
      id,
      source,
      accountId,
      createdAt,
      status,
      reason,
      ...(report && { report: { ...report, issues: [] } }),
    }),
  );
  for (let next: string | undefined, first = true; first || next;) {
    first = false;
    const page = await storage.list(SNAPSHOT, {
      prefix: `${id}/`,
      ...(next && { after: next }),
      limit: 500,
    });
    for (const { key } of page.items) await storage.delete(SNAPSHOT, key);
    next = page.next;
  }
  return true;
}
