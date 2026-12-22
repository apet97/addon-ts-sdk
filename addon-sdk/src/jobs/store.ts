import { listRows, readRow, type JobRow } from "./ledger";
import { loadSubject, repairInterrupted, repairOpenSlots } from "./repair";
import { readReceipt, type JobReceipt } from "./receipts";
import { jobLeases, type JobLeases } from "./leases";
import { bounded, DEFAULT_JOB_LEASE_MS, INTERRUPTED_JOB_MESSAGE } from "./options";
import type { SqlDatabase } from "../stores/sql";
import { defineJobStates, STANDARD_JOB_STATES, type JobStateTableSpec } from "./states";
import { moveSubject, type JobMove } from "./moves";
import {
  createSubject,
  readSubject,
  type NewSubject,
  type JobSubject,
  type Storage,
  type SubjectResult,
} from "./subjects";

const MAX_ROWS_LISTED = 1_000;

export interface JobStoreOptions<T extends JobStateTableSpec = typeof STANDARD_JOB_STATES> {
  readonly states?: T;
  readonly leaseMs?: number;
  readonly interruptedJobMessage?: string;
  readonly now?: () => number;
}

export interface JobStore<T extends JobStateTableSpec = typeof STANDARD_JOB_STATES>
  extends Storage<T>, JobLeases {
  createSubject(input: NewSubject<T>): Promise<SubjectResult<T>>;
  moveSubject(move: JobMove<T>): Promise<SubjectResult<T>>;
  getSubject(subjectId: string): Promise<JobSubject<T> | undefined>;
  getRow(subjectId: string, rowKey: string): Promise<JobRow | undefined>;
  /** Up to `limit` rows (default 500, at most 1,000) of the subject's current generation in row key order, after `after`. */
  listRows(
    subjectId: string,
    options?: { readonly after?: string; readonly limit?: number },
  ): Promise<JobRow[]>;
  /** The receipt of a run. It stays for seven days after the run started. Then the next start of the subject deletes it. */
  getReceipt(id: string): Promise<JobReceipt | undefined>;
  /** Returns the number of receipts interrupted by this sweep. */
  repairInterrupted(): Promise<number>;
}

/** Apply migrateJobs once before the first store operation. */
export function createJobStore<const T extends JobStateTableSpec = typeof STANDARD_JOB_STATES>(
  db: SqlDatabase,
  options: JobStoreOptions<T> = {},
): JobStore<T> {
  if (!["sqlite", "postgres", "d1"].includes(db.dialect))
    throw new TypeError("Jobs need a durable SQL database.");
  const states = defineJobStates(options.states ?? STANDARD_JOB_STATES) as T;
  const now = options.now ?? Date.now;
  const storage = {
    db,
    states,
    now,
    interruptedJobMessage: options.interruptedJobMessage ?? INTERRUPTED_JOB_MESSAGE,
    ...jobLeases(db, now, bounded(options.leaseMs ?? DEFAULT_JOB_LEASE_MS, "leaseMs")),
  };
  async function reopened(
    identity: () => Promise<{ workspaceId: string; addonId: string } | undefined>,
    attempt: () => Promise<SubjectResult<T>>,
  ): Promise<SubjectResult<T>> {
    const result = await attempt();
    if (result.ok || result.reason !== "open-subject-exists") return result;
    const owner = await identity();
    return owner && (await repairOpenSlots(storage, owner.workspaceId, owner.addonId))
      ? attempt()
      : result;
  }
  return Object.freeze<JobStore<T>>({
    ...storage,
    getRow: (id: string, rowKey: string) => readRow(db, id, rowKey),
    async listRows(id: string, options: { readonly after?: string; readonly limit?: number } = {}) {
      const subject = await readSubject(storage, id);
      if (!subject) return [];
      const limit = bounded(options.limit ?? MAX_ROWS_LISTED / 2, "limit", 1, MAX_ROWS_LISTED);
      return listRows(db, id, subject.generation, { after: options.after, limit });
    },
    async getReceipt(id: string) {
      const receipt = await readReceipt(db, id);
      if (receipt?.status !== "running") return receipt;
      const subject = await loadSubject(storage, receipt.subjectId, receipt.generation, receipt.id);
      if (subject?.status === "running" && subject.runningOwner === receipt.owner) return receipt;
      return readReceipt(db, id);
    },
    createSubject: (input: NewSubject<T>) =>
      reopened(
        async () => input,
        () => createSubject(storage, input),
      ),
    moveSubject: (move: JobMove<T>) =>
      reopened(
        () => readSubject(storage, move.subjectId),
        () => moveSubject(storage, move),
      ),
    getSubject: (subjectId: string) => loadSubject(storage, subjectId),
    repairInterrupted: () => repairInterrupted(storage),
  });
}
