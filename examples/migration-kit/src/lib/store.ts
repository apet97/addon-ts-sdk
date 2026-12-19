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
  readonly expected: Totals;
  readonly actual: Totals;
  readonly issueCount: number;
  readonly issues: readonly Issue[];
}

export type MemberRates = {
  readonly hourlyCents: number | null;
  readonly costCents: number | null;
};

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
  /** Project member rates before the first import started, by "projectId|userId". */
  readonly preRates?: Readonly<Record<string, MemberRates>>;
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

export type ReceiptState =
  "pending" | "sending" | "possibly-committed" | "created" | "refused";

/**
 * What the add-on knows about one source row in this workspace, kept across migrations until uninstall. `sending` is
 * written before a create goes out, so a crash during the send leaves a receipt that is read back, never sent again.
 */
export interface Receipt {
  readonly state: ReceiptState;
  readonly hash: string;
  readonly userId: string;
  readonly migrationId: string;
  readonly attempts: number;
  readonly targetId?: string;
  readonly sentAt?: number;
  readonly reason?: string;
}

const MIGRATION = "migration";
const CLOSED = "closed";
const SNAPSHOT = "snapshot";
const RECEIPT = "receipt";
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

/** Close the open migration: keep a summary and delete its snapshot. Receipts stay until uninstall. */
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

/** The job subject of a migration's final check. The import job uses the migration ID. */
export function checkSubject(migrationId: string): string {
  return `check-${migrationId}`;
}

export function receiptKey(
  source: SourceKind,
  accountId: string,
  kind: "entry" | "project",
  sourceId: string,
): string {
  return `${source}:${accountId}:${kind}:${sourceId}`;
}

export async function readReceipt(
  storage: WorkspaceData,
  key: string,
): Promise<DataItem<Receipt> | undefined> {
  return storage.get<Receipt>(RECEIPT, key);
}

/** Every receipt of one source account and kind, by source ID. */
export async function receiptsOf(
  storage: WorkspaceData,
  source: SourceKind,
  accountId: string,
  kind: "entry" | "project",
): Promise<Map<string, Receipt>> {
  const prefix = receiptKey(source, accountId, kind, "");
  const found = new Map<string, Receipt>();
  for (let next: string | undefined, first = true; first || next;) {
    first = false;
    const page = await storage.list<Receipt>(RECEIPT, {
      prefix,
      ...(next && { after: next }),
      limit: 500,
    });
    for (const item of page.items)
      found.set(item.key.slice(prefix.length), item.value);
    next = page.next;
  }
  return found;
}

/** Write a receipt only if it is still at `revision` (0: it must not exist). Returns the new revision, or undefined. */
export async function writeReceipt(
  storage: WorkspaceData,
  key: string,
  receipt: Receipt,
  revision: number,
): Promise<number | undefined> {
  const written = await storage.put(RECEIPT, key, json(receipt), {
    expectedRevision: revision,
  });
  return written.ok ? written.revision : undefined;
}
