import {
  inputRefusalOf,
  type AddonJobContext,
  type AddonJobs,
  type WorkspaceData,
} from "@apet97/clockify-addon-sdk/define";
import {
  JobFenceError,
  type JobRow,
  type ReadbackOutcome,
  type WriteOutcome as RowOutcome,
} from "@apet97/clockify-addon-sdk/jobs";
import { policy } from "@apet97/clockify115-sdk/behavior";
import { createClockifyLag } from "@apet97/clockify115-sdk/lag";
import {
  resolveUncertainWrite,
  type WriteOutcome,
} from "@apet97/clockify115-sdk/write-outcome";
import {
  MigrationFailure,
  sameEntry,
  type Destination,
  type DestProject,
  type DestUser,
  type EntryBody,
  type ListedEntry,
  type ReadRates,
} from "./clockify.js";
import {
  buildPlan,
  latestRates,
  pairKey,
  rows,
  type Plan,
  type PlannedRow,
} from "./plan.js";
import { giveBack, isChanged, lend } from "./rates.js";
import { marker, markerOf, receiptsOf, rowKey, type Marker } from "./rows.js";
import { billableCents, seconds } from "./source.js";
import {
  snapshotEntries,
  snapshotMeta,
  updateMigration,
  type Issue,
  type LentRates,
  type Migration,
  type Reconciliation,
  type Totals,
} from "./store.js";

/** Clockify refusing this many rows in a row stops the import: a workspace setting refuses every entry. */
export const REFUSALS_IN_A_ROW = 5;
/** The most sends of one row in one run. Each repeat follows a read-back that confirmed the entry is absent. */
export const MAX_SENDS = 3;
/** The most rows that a message names. */
const EDITED_NAMED = 5;
const MAX_DESCRIPTION = 3_000;
const MAX_ISSUES_KEPT = 200;
const NO_RATES = { hourlyCents: null, costCents: null };
/** Wait this long after the import before reading entries back, so Clockify lists the last ones. */
export const FINAL_CHECK_SETTLE_MS = policy.lag.final;

/** The row reason of a request that never left the add-on. */
const NOT_SENT = "not-sent";
/** The row reason of a create Clockify refused for its own rate limit on every send: nothing was applied. */
const RATE_LIMITED = "rate-limited";
/** The row reason of a confirmed absence: Clockify does not have what was sent. */
const ABSENT = "absent";
/** An error reply's row reason starts with this, then the reply's code. */
const REPLIED = "replied:";

/** What the engine needs from its runtime: the job context of the source account's subject. */
export interface EngineRuntime {
  readonly storage: WorkspaceData;
  readonly jobs: Pick<AddonJobs, "rows">;
  now(): number;
  /** Throws when another process took the job over. */
  fence(): Promise<void>;
  /** Waits on the add-on's clock. */
  sleep(ms: number): Promise<void>;
  progress(report: {
    done: number;
    total?: number;
    message?: string;
  }): Promise<void>;
  readonly processRow: AddonJobContext["processRow"];
  readonly releaseRow: AddonJobContext["releaseRow"];
  getRow(rowKey: string): Promise<JobRow | undefined>;
}

export type ImportResult =
  | { readonly status: "imported"; readonly written: number }
  | {
      readonly status: "stopped";
      readonly code: string;
      readonly message: string;
    };

/** The description Clockify takes: at most 3,000 characters, with < and > written as ‹ and ›. */
export function description(notes: string | undefined): string | undefined {
  if (!notes) return undefined;
  return notes
    .replaceAll("<", "‹")
    .replaceAll(">", "›")
    .slice(0, MAX_DESCRIPTION);
}

function body(row: PlannedRow, projectId: string | undefined): EntryBody {
  const text = description(row.entry.notes);
  return {
    userId: row.userId,
    start: row.entry.start,
    end: row.entry.end,
    ...(text && { description: text }),
    ...(projectId && { projectId }),
    billable: row.entry.billable,
  };
}

class Stop extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Build a migration's plan from its stored snapshot, the row outcomes of its source account and the workspace now. */
export async function currentPlan(
  ctx: {
    readonly storage: WorkspaceData;
    readonly jobs: Pick<AddonJobs, "rows">;
  },
  migration: Migration,
  users: readonly DestUser[],
  destProjects: readonly DestProject[],
  finalCheck = false,
): Promise<Plan> {
  const meta = await snapshotMeta(ctx.storage, migration.id);
  const entries = await snapshotEntries(
    ctx.storage,
    migration.id,
    migration.chunks,
  );
  return buildPlan({
    entries,
    people: meta.people,
    projects: meta.projects,
    mapping: migration.mapping,
    users,
    destProjects,
    receipts: await receiptsOf(ctx.jobs, migration, "entry"),
    projectReceipts: await receiptsOf(ctx.jobs, migration, "project"),
    migrationId: migration.id,
    readAt: migration.createdAt,
    finalCheck,
  });
}

/** The Clockify project of a row: its mapped project, or the one the import created. */
export async function projectOf(
  runtime: Pick<EngineRuntime, "getRow">,
  row: PlannedRow,
): Promise<string | undefined> {
  if (!row.project) return undefined;
  if ("id" in row.project) return row.project.id;
  const created = await runtime.getRow(rowKey("project", row.project.create));
  return created?.status === "created" ? created.targetId : undefined;
}

/**
 * The SDK row outcome of a Clockify write. Only a request that never left the add-on, or one Clockify refused for its
 * own rate limit on every send, is refused. `ctx.clockify` does not send a row that Clockify is known to refuse, such as
 * one of more than 999 hours. Another send gives the same answer, so the row keeps Clockify's message as its reason.
 */
function rowOutcome(
  outcome: WriteOutcome<{ id: string }>,
): RowOutcome<{ id: string }> {
  if (outcome.status === "created") return outcome;
  const refusal =
    outcome.status === "refused" ? inputRefusalOf(outcome.error) : undefined;
  if (refusal !== undefined) return { status: "refused", reason: refusal };
  // From the error the kit sees that the job stopped before the write left. Then the next run sends the row.
  if (outcome.status === "refused")
    return {
      status: "refused",
      reason: outcome.reason.kind === "rate-limited" ? RATE_LIMITED : NOT_SENT,
      error: outcome.error,
    };
  return {
    status: "possibly-committed",
    cause:
      outcome.cause === "error-reply"
        ? `${REPLIED}${outcome.code ?? "error-reply"}`
        : outcome.cause,
  };
}

/**
 * Run or continue the import of a migration. Every write is a row of the SDK's `processRow`, keyed by source row:
 * it is sent at most once, and a send whose answer was lost, or a process that died during it, is read back from
 * Clockify with the peer SDK's `resolveUncertainWrite` before anything else happens to that row.
 */
export async function runImport(
  runtime: EngineRuntime,
  destination: Destination,
  migration: Migration,
  plan: Plan,
): Promise<ImportResult> {
  const all = rows(plan);
  const refusedInARow: string[] = [];
  const lag = createClockifyLag({ sleep: (ms) => runtime.sleep(ms) });
  let done = 0;
  const report = (message: string) =>
    runtime.progress({ done, total: all.length, message });

  /**
   * Read back an uncertain send. An error reply whose entry is confirmed absent is Clockify's refusal. After a lost
   * answer, an entry that a person edited since is not found either, so `isEdited` looks for one like it.
   */
  async function settle<T>(
    reason: string,
    search: () => Promise<T | undefined>,
    isEdited?: () => Promise<boolean>,
  ): Promise<ReadbackOutcome<T> | RowOutcome<T>> {
    const found = await resolveUncertainWrite<T>(
      async () => {
        try {
          const value = await search();
          return value ? { status: "found", value } : { status: "absent" };
        } catch (error) {
          return { status: "unreadable", reason: "search failed", error };
        }
      },
      { lag },
    );
    switch (found.status) {
      case "found":
        return found;
      case "unreadable":
        return { status: "unreadable", reason: found.reason };
      case "absent":
        if (reason.startsWith(REPLIED))
          return { status: "refused", reason: reason.slice(REPLIED.length) };
        return (await isEdited?.())
          ? { status: "unreadable", reason: "edited" }
          : { status: "absent", confirmed: true };
    }
  }

  /**
   * Send one row through processRow until Clockify has it or refused it. A confirmed absence is sent again, at most
   * MAX_SENDS times in this run; a request that never left the add-on, or that Clockify refused for its rate limit
   * on every send, stops the import so a later run sends it.
   */
  async function send(
    key: string,
    value: Marker,
    write: (signal: AbortSignal) => Promise<WriteOutcome<{ id: string }>>,
    search: (sent: Marker) => Promise<{ id: string } | undefined>,
    isEdited?: (sent: Marker) => Promise<boolean>,
  ) {
    for (let sends = 1; ; sends++) {
      await runtime.fence();
      const row = await runtime.processRow({
        rowKey: key,
        marker: marker(value),
        // The signal ends the send when the lease ends, so a worker that lost the job sends nothing.
        send: async (_, { signal }) => rowOutcome(await write(signal)),
        readBack: (stored, prior) =>
          settle(
            prior.reason,
            () => search(markerOf(stored)),
            isEdited && (() => isEdited(markerOf(stored))),
          ),
      });
      if (row.status === "refused" && row.reason === NOT_SENT) {
        await runtime.releaseRow(key);
        throw new Stop(
          "CLOCKIFY_UNAVAILABLE",
          "Clockify did not take the entries. Continue the import later.",
        );
      }
      if (row.status === "refused" && row.reason === RATE_LIMITED) {
        await runtime.releaseRow(key);
        throw new Stop(
          "CLOCKIFY_RATE_LIMITED",
          "Clockify kept refusing entries for its rate limit. Continue the import later; nothing was written twice.",
        );
      }
      if (
        row.status === "refused" &&
        row.reason === ABSENT &&
        sends < MAX_SENDS
      ) {
        await runtime.releaseRow(key);
        continue;
      }
      return row;
    }
  }

  const projectIds = new Map<string, string>();
  async function project(row: PlannedRow): Promise<string | undefined> {
    if (!row.project) return undefined;
    if ("id" in row.project) return row.project.id;
    const { create: sourceId, name } = row.project;
    const known = projectIds.get(sourceId);
    if (known) return known;
    const result = await send(
      rowKey("project", sourceId),
      { migrationId: migration.id, hash: name, name },
      (signal) => destination.createProject(name, signal),
      (sent) => destination.findProject(sent.name ?? name),
    );
    switch (result.status) {
      case "created":
        projectIds.set(sourceId, result.targetId);
        return result.targetId;
      case "refused":
        // The next start sends it again.
        await runtime.releaseRow(rowKey("project", sourceId));
        throw new Stop(
          "PROJECT_REFUSED",
          `Clockify refused to create the project ${name}.`,
        );
      case "possibly-committed":
        throw new Stop(
          "PROJECT_UNCONFIRMED",
          `Clockify did not confirm the project ${name}. Continue the import later.`,
        );
    }
  }

  let lent = migration.lent;
  /** Store whose rates are the import's now, so that they come back also when this process dies. */
  async function keepLent(next: LentRates | undefined, changed: boolean) {
    const left = changed && (next ?? lent)?.who;
    await runtime.fence();
    await updateMigration(runtime.storage, (current) =>
      current.id === migration.id
        ? {
            ...current,
            lent: next,
            ...(left && {
              ratesLeft: [...new Set([...(current.ratesLeft ?? []), left])],
            }),
          }
        : undefined,
    );
    lent = next;
  }
  /** Give the member who has rates of the import the own ones again. */
  async function ownRates() {
    if (lent)
      await keepLent(undefined, await giveBack(destination, lent, true));
  }

  /** The IDs of the entries that the imports of this source account wrote. */
  async function ownEntries() {
    const receipts = await receiptsOf(runtime.jobs, migration, "entry");
    return new Set(
      [...receipts.values()].flatMap(({ targetId }) => targetId ?? []),
    );
  }

  const editedRows: string[] = [];
  /** Write a row unless Clockify has it, or refused it since the admin last started this migration. */
  async function write(row: PlannedRow) {
    const key = rowKey("entry", row.entry.id);
    const prior = await runtime.getRow(key);
    if (prior?.status === "refused") {
      const sent = markerOf(prior.marker);
      if (sent.migrationId === migration.id && sent.start === migration.starts)
        return void done++;
      // Refused before this start: the admin may have removed the cause.
      await runtime.releaseRow(key);
    }
    const target = body(row, await project(row));
    let edited = false;
    const result = await send(
      key,
      {
        migrationId: migration.id,
        ...(migration.starts && { start: migration.starts }),
        hash: row.hash,
        body: target,
      },
      (signal) => destination.createEntry(target, signal),
      (sent) => destination.findEntry(sent.body ?? target),
      async (sent) =>
        (edited = await destination.hasEdited(
          sent.body ?? target,
          await ownEntries(),
        )),
    );
    done++;
    switch (result.status) {
      case "created":
        refusedInARow.length = 0;
        return;
      case "possibly-committed":
        // A second send could make a second entry. The other rows go on, and the end of the import names this one.
        if (edited)
          return void editedRows.push(`${row.entry.id} (${row.entry.start})`);
        throw new Stop(
          "UNCONFIRMED",
          "Clockify did not confirm some entries in time. Continue the import later; they are read back first.",
        );
      case "refused": {
        if (result.reason === ABSENT) return;
        refusedInARow.push(key);
        if (refusedInARow.length < REFUSALS_IN_A_ROW) return;
        for (const earlier of refusedInARow) await runtime.releaseRow(earlier);
        throw new Stop(
          "ROW_REJECTED",
          `Clockify refused ${REFUSALS_IN_A_ROW} entries in a row (${result.reason}), so the import stopped: a workspace setting may refuse every entry, such as a lock date, a required field or Force timer. Fix it, preview again and continue; these entries are sent again.`,
        );
      }
    }
  }

  try {
    if (plan.blockers.length)
      throw new Stop(
        "MAPPING_BLOCKED",
        plan.blockers.map((b) => b.message).join(" "),
      );
    // The run before can have stopped or died while a member had its rates.
    await ownRates();
    await report("Writing entries without a project.");
    for (const row of plan.plain) await write(row);
    const latest = latestRates(plan);
    for (const stream of plan.streams) {
      const { userId, who } = stream;
      const ownAfterwards = latest.get(pairKey(stream));
      for (const segment of stream.segments) {
        const projectId = await project(segment.rows[0]!);
        if (ownAfterwards && projectId) {
          const rates = {
            hourlyCents:
              segment.billableCents > 0 ? segment.billableCents : null,
            costCents: plan.costRates ? segment.costCents : null,
          };
          const now: ReadRates =
            (await destination.memberRates(projectId, userId)) ?? NO_RATES;
          const member = { projectId, userId, who };
          const next = lend(
            member,
            rates,
            now,
            ownAfterwards,
            now.at ?? runtime.now(),
            lent,
          );
          await keepLent(next, lent !== undefined && isChanged(lent, now));
          await destination.setMemberRates(projectId, userId, {
            ...rates,
            since: next.since,
          });
        }
        for (const row of segment.rows) await write(row);
        await report("Writing entries by rate period.");
      }
      await ownRates();
    }
    if (editedRows.length) {
      const more = editedRows.length - EDITED_NAMED;
      const named = editedRows.slice(0, EDITED_NAMED).join(", ");
      throw new Stop(
        "ENTRY_EDITED",
        `Clockify may have added ${editedRows.length === 1 ? "row" : "rows"} ${named}${more > 0 ? ` and ${more} more` : ""}, but it has only an entry like it that a person may have changed. The import does not write it again. If that entry is other work, leave it and add the missing one by hand, with the times, project and description of the source. If it is the changed one, give it these values again or delete it. Then continue the import.`,
      );
    }
    await report("The import is complete.");
    return { status: "imported", written: done };
  } catch (error) {
    // An import can stay stopped for long, or be closed. When Clockify does not take the rates now, they stay stored,
    // and the next start or Close gives them back.
    if (!(error instanceof JobFenceError))
      await ownRates().catch(() => undefined);
    if (error instanceof Stop)
      return { status: "stopped", code: error.code, message: error.message };
    if (error instanceof MigrationFailure)
      return { status: "stopped", code: error.code, message: error.message };
    throw error;
  }
}

function hourlyOf(entry: ListedEntry): number | undefined {
  const amount = entry.hourlyRate?.amount;
  return typeof amount === "number" ? amount : undefined;
}

/**
 * Read back every row the migration wrote and compare it with the source: person, times, project, billable state,
 * description and, where Clockify shows it, the hourly rate. A refused row counts in the expected total and fails the
 * check, because Clockify does not have its time. An entry deleted in Clockify is reported missing and its row is
 * released, so the next import writes it again. A check with rows held back does not pass: Clockify lacks their time.
 */
export async function reconcile(
  runtime: EngineRuntime,
  migration: Migration,
  plan: Plan,
  read: (id: string) => Promise<ListedEntry | "missing">,
): Promise<Reconciliation> {
  const issues: Issue[] = [];
  let issueCount = 0;
  const issue = (value: Issue) => {
    issueCount++;
    if (issues.length < MAX_ISSUES_KEPT) issues.push(value);
  };
  const expected = { seconds: 0, billableCents: 0 };
  const actual = { seconds: 0, billableCents: 0 };
  let compared = 0;
  let refused = 0;
  let missing = 0;
  let ratesNotShown = 0;
  for (const row of rows(plan)) {
    await runtime.fence();
    const key = rowKey("entry", row.entry.id);
    const receipt = await runtime.getRow(key);
    const source = row.entry;
    const rate = source.billable ? (source.billableRateCents ?? 0) : 0;
    expected.seconds += seconds(source);
    expected.billableCents += billableCents(source);
    if (receipt?.status === "refused") {
      refused++;
      issue({
        sourceId: source.id,
        field: "refused",
        expected: "created",
        actual: receipt.reason,
      });
      continue;
    }
    if (receipt?.status !== "created") {
      issue({
        sourceId: source.id,
        field: "written",
        expected: "created",
        actual: receipt?.status ?? "none",
      });
      continue;
    }
    const entry = await read(receipt.targetId);
    if (entry === "missing") {
      missing++;
      issue({
        sourceId: source.id,
        field: "missing",
        expected: receipt.targetId,
      });
      // Clockify no longer has the entry: the next import of this migration writes it again.
      await runtime.releaseRow(key);
      continue;
    }
    compared++;
    const target = body(row, await projectOf(runtime, row));
    const start = entry.timeInterval?.start ?? "";
    const end = entry.timeInterval?.end ?? "";
    const shown = { start, end };
    actual.seconds += start && end ? seconds(shown) : 0;
    const hourly = hourlyOf(entry);
    if (hourly === undefined) {
      ratesNotShown++;
      actual.billableCents += billableCents(source);
    } else
      actual.billableCents +=
        entry.billable && start && end
          ? Math.round((hourly * seconds(shown)) / 3_600)
          : 0;
    if (entry.userId && entry.userId !== row.userId)
      issue({
        sourceId: source.id,
        field: "person",
        expected: row.userId,
        actual: entry.userId,
      });
    if (!sameEntry(target, entry))
      issue({
        sourceId: source.id,
        field: "entry",
        expected: `${target.start} ${target.end}`,
        actual: `${start} ${end}`,
      });
    if ((entry.billable ?? false) !== source.billable)
      issue({
        sourceId: source.id,
        field: "billable",
        expected: String(source.billable),
        actual: String(entry.billable),
      });
    if (hourly !== undefined && source.billable && hourly !== rate)
      issue({
        sourceId: source.id,
        field: "rate",
        expected: String(rate),
        actual: String(hourly),
      });
  }
  const totals = (value: Totals) => ({ ...value });
  return {
    status:
      issueCount === 0 &&
      plan.changedSinceImport === 0 &&
      expected.seconds === actual.seconds &&
      expected.billableCents === actual.billableCents
        ? "passed"
        : "failed",
    at: runtime.now(),
    compared,
    refused,
    missing,
    ratesNotShown,
    changedSinceImport: plan.changedSinceImport,
    expected: totals(expected),
    actual: totals(actual),
    issueCount,
    issues,
  };
}
