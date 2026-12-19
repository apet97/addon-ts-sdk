import type { WorkspaceData } from "@apet97/clockify-addon-sdk/define";
import { policy } from "@apet97/clockify115-sdk/behavior";
import {
  MigrationFailure,
  sameEntry,
  type Destination,
  type DestProject,
  type DestUser,
  type EntryBody,
  type ListedEntry,
} from "./clockify.js";
import {
  buildPlan,
  finalRates,
  needsRates,
  rows,
  type Plan,
  type PlannedRow,
} from "./plan.js";
import { billableCents, seconds } from "./source.js";
import {
  readReceipt,
  receiptKey,
  receiptsOf,
  snapshotEntries,
  snapshotMeta,
  writeReceipt,
  type Issue,
  type Migration,
  type Receipt,
  type Reconciliation,
  type Totals,
} from "./store.js";

/** Clockify refusing this many rows in a row stops the import: a workspace setting refuses every entry. */
export const REFUSALS_IN_A_ROW = 5;
/** The most creates of one row. Each repeat follows a read-back that confirmed the entry is absent. */
export const MAX_SENDS = 3;
/** The most repeats of a request that never left the add-on. */
const NOT_TAKEN_REPEATS = 5;
/** Wait this long after an uncertain create before reading it back. */
const UNCERTAIN_CREATE_SETTLE_MS = policy.lag.uncertainCreate;
/** An entry still missing this long after the first read-back is absent. */
const ABSENCE_CONFIRM_MS = policy.lag.absence;
const SETTLE_TICK_MS = 250;
const MAX_SETTLE_TICKS = 1_200;
const MAX_DESCRIPTION = 3_000;
const MAX_ISSUES_KEPT = 200;
/** Wait this long after the import before reading entries back, so Clockify lists the last ones. */
export const FINAL_CHECK_SETTLE_MS = 30_000;

/** What the engine needs from its runtime. The add-on passes the job context; nothing here is source-specific. */
export interface EngineRuntime {
  readonly storage: WorkspaceData;
  now(): number;
  /** Throws when another process took the job over. */
  fence(): Promise<void>;
  sleep(ms: number): Promise<void>;
  progress(report: {
    done: number;
    total?: number;
    message?: string;
  }): Promise<void>;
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

const LEASE_LOST = () =>
  new Stop(
    "LEASE_LOST",
    "Another import process changed this migration's receipts; this one stopped.",
  );

type RowResult = "written" | "refused" | "uncertain";

/** Build a migration's plan from its stored snapshot, its receipts and the workspace as it is now. */
export async function currentPlan(
  storage: WorkspaceData,
  migration: Migration,
  users: readonly DestUser[],
  destProjects: readonly DestProject[],
): Promise<Plan> {
  const meta = await snapshotMeta(storage, migration.id);
  const entries = await snapshotEntries(
    storage,
    migration.id,
    migration.chunks,
  );
  const receipts = await receiptsOf(
    storage,
    migration.source,
    migration.accountId,
    "entry",
  );
  return buildPlan({
    entries,
    people: meta.people,
    projects: meta.projects,
    mapping: migration.mapping,
    users,
    destProjects,
    receipts,
    migrationId: migration.id,
  });
}

/** The Clockify project of a row: its mapped project, or the one a receipt says the import created. */
export async function projectOf(
  storage: WorkspaceData,
  migration: Migration,
  row: PlannedRow,
): Promise<string | undefined> {
  if (!row.project) return undefined;
  if ("id" in row.project) return row.project.id;
  const receipt = await readReceipt(
    storage,
    receiptKey(
      migration.source,
      migration.accountId,
      "project",
      row.project.create,
    ),
  );
  return receipt?.value.state === "created"
    ? receipt.value.targetId
    : undefined;
}

/**
 * Run or continue the import of a migration. Every write goes through a receipt keyed by source, account and source
 * row: a receipt is marked `sending` before the create goes out, so a create whose answer was lost, or a process that
 * died during it, is read back from Clockify and never sent again blind.
 */
export async function runImport(
  runtime: EngineRuntime,
  destination: Destination,
  migration: Migration,
  plan: Plan,
): Promise<ImportResult> {
  const { storage } = runtime;
  const all = rows(plan);
  const refusedInARow: { key: string; revision: number; receipt: Receipt }[] =
    [];
  let done = 0;
  const report = (message: string) =>
    runtime.progress({ done, total: all.length, message });

  async function project(row: PlannedRow): Promise<string | undefined> {
    if (!row.project) return undefined;
    if ("id" in row.project) return row.project.id;
    return ensureProject(row.project.create, row.project.name);
  }

  const projectIds = new Map<string, string>();
  async function ensureProject(
    sourceId: string,
    name: string,
  ): Promise<string> {
    const known = projectIds.get(sourceId);
    if (known) return known;
    const key = receiptKey(
      migration.source,
      migration.accountId,
      "project",
      sourceId,
    );
    for (let attempt = 0; attempt < MAX_SENDS; attempt++) {
      await runtime.fence();
      const item = await readReceipt(storage, key);
      if (item?.value.state === "created" && item.value.targetId) {
        projectIds.set(sourceId, item.value.targetId);
        return item.value.targetId;
      }
      if (
        item &&
        item.value.state !== "pending" &&
        item.value.state !== "refused"
      ) {
        const found = await destination.findProject(name);
        if (found) {
          await save(
            key,
            { ...item.value, state: "created", targetId: found.id },
            item.revision,
          );
          projectIds.set(sourceId, found.id);
          return found.id;
        }
      }
      const sending: Receipt = {
        state: "sending",
        hash: name,
        userId: "",
        migrationId: migration.id,
        attempts: (item?.value.attempts ?? 0) + 1,
        sentAt: runtime.now(),
      };
      const revision = await save(key, sending, item?.revision ?? 0);
      const outcome = await destination.createProject(name);
      if (outcome.status === "created") {
        await save(
          key,
          { ...sending, state: "created", targetId: outcome.value.id },
          revision,
        );
        projectIds.set(sourceId, outcome.value.id);
        return outcome.value.id;
      }
      if (outcome.status === "refused") {
        // Only a request that never left the add-on is refused.
        await save(key, { ...sending, state: "pending" }, revision);
        continue;
      }
      // AM-4: no answer proves that Clockify did not create the project, so the receipt stays uncertain and the next
      // start reads it back first. An error reply stops the import instead of sending the project again.
      await save(key, { ...sending, state: "possibly-committed" }, revision);
      if (outcome.cause === "error-reply")
        throw new Stop(
          "PROJECT_REFUSED",
          `Clockify refused to create the project ${name}.`,
        );
    }
    throw new Stop(
      "PROJECT_UNCONFIRMED",
      `Clockify did not confirm the project ${name}. Continue the import later.`,
    );
  }

  async function save(
    key: string,
    receipt: Receipt,
    revision: number,
  ): Promise<number> {
    const written = await writeReceipt(storage, key, receipt, revision);
    if (written === undefined) throw LEASE_LOST();
    return written;
  }

  /** Send one row whose receipt allows a send. */
  async function send(
    row: PlannedRow,
    target: EntryBody,
    key: string,
    prior: Receipt | undefined,
    revision: number,
  ): Promise<RowResult> {
    let current = revision;
    let attempts = prior?.attempts ?? 0;
    for (let repeat = 0; ; repeat++) {
      await runtime.fence();
      if (attempts >= MAX_SENDS) {
        await save(
          key,
          {
            ...base(row, attempts),
            state: "refused",
            reason: "NOT_CREATED_AFTER_READ_BACKS",
          },
          current,
        );
        return "refused";
      }
      attempts++;
      const sending: Receipt = {
        ...base(row, attempts),
        state: "sending",
        sentAt: runtime.now(),
      };
      current = await save(key, sending, current);
      const outcome = await destination.createEntry(target);
      switch (outcome.status) {
        case "created":
          await save(
            key,
            { ...sending, state: "created", targetId: outcome.value.id },
            current,
          );
          refusedInARow.length = 0;
          return "written";
        case "possibly-committed": {
          await save(key, { ...sending, state: "possibly-committed" }, current);
          if (outcome.cause !== "error-reply") return "uncertain";
          // AM-4: Clockify's error reply does not prove the entry was not stored. Read it back before the row
          // counts as refused, and before the next row is sent, so refusals in a row stay in row order.
          const read = await readBack(target, sending.sentAt ?? runtime.now());
          if (read === "unconfirmed") return "uncertain";
          const item = await readReceipt(storage, key);
          if (!item) throw LEASE_LOST();
          current = item.revision;
          if (read) {
            await save(
              key,
              { ...sending, state: "created", targetId: read.id },
              current,
            );
            refusedInARow.length = 0;
            return "written";
          }
          const kind = outcome.code ?? "error-reply";
          const refused: Receipt = {
            ...sending,
            state: "refused",
            reason: kind,
          };
          const saved = await save(key, refused, current);
          refusedInARow.push({ key, revision: saved, receipt: refused });
          if (refusedInARow.length >= REFUSALS_IN_A_ROW) {
            for (const earlier of refusedInARow)
              await save(
                earlier.key,
                { ...earlier.receipt, state: "pending" },
                earlier.revision,
              );
            throw new Stop(
              "ROW_REJECTED",
              `Clockify refused ${REFUSALS_IN_A_ROW} entries in a row (${kind}), so the import stopped: a workspace setting may refuse every entry, such as a lock date, a required field or Force timer. Fix it, preview again and continue; these entries are sent again.`,
            );
          }
          return "refused";
        }
        case "refused":
          // The request never left the add-on: it may be sent again.
          attempts--;
          current = await save(
            key,
            { ...sending, attempts, state: "pending" },
            current,
          );
          if (repeat < NOT_TAKEN_REPEATS) continue;
          throw new Stop(
            "CLOCKIFY_UNAVAILABLE",
            "Clockify did not take the entries. Continue the import later.",
          );
      }
    }
  }

  /**
   * Read back the entry of a create that got an error reply: wait for Clockify to list it, then look until its absence
   * is confirmed. Returns the entry, undefined when it is absent, or "unconfirmed" when neither is known in time.
   */
  async function readBack(
    target: EntryBody,
    sentAt: number,
  ): Promise<{ id: string } | undefined | "unconfirmed"> {
    for (let tick = 0; tick < MAX_SETTLE_TICKS; tick++) {
      await runtime.fence();
      const age = runtime.now() - sentAt;
      if (age >= UNCERTAIN_CREATE_SETTLE_MS) {
        try {
          const found = await destination.findEntry(target);
          if (found) return found;
          if (age >= UNCERTAIN_CREATE_SETTLE_MS + ABSENCE_CONFIRM_MS)
            return undefined;
        } catch {
          // An unreadable list proves nothing; look again.
        }
      }
      await runtime.sleep(SETTLE_TICK_MS);
    }
    return "unconfirmed";
  }

  function base(row: PlannedRow, attempts: number): Omit<Receipt, "state"> {
    return {
      hash: row.hash,
      userId: row.userId,
      migrationId: migration.id,
      attempts,
    };
  }

  /** Write a row unless its receipt says it is written, refused in this migration, or waiting for a read-back. */
  async function write(
    row: PlannedRow,
    uncertain: Map<string, { row: PlannedRow; target: EntryBody }>,
  ) {
    const projectId = await project(row);
    const target = body(row, projectId);
    const key = receiptKey(
      migration.source,
      migration.accountId,
      "entry",
      row.entry.id,
    );
    const item = await readReceipt(storage, key);
    const receipt = item?.value;
    if (receipt?.state === "created") return void done++;
    if (receipt?.state === "refused" && receipt.migrationId === migration.id)
      return void done++;
    if (
      receipt?.state === "sending" ||
      receipt?.state === "possibly-committed"
    ) {
      uncertain.set(key, { row, target });
      return;
    }
    const result = await send(row, target, key, receipt, item?.revision ?? 0);
    if (result === "uncertain") uncertain.set(key, { row, target });
    else done++;
  }

  /** Read back every uncertain row until each is found, confirmed absent and sent again, or time runs out. */
  async function settle(
    uncertain: Map<string, { row: PlannedRow; target: EntryBody }>,
  ) {
    for (let tick = 0; uncertain.size; tick++) {
      if (tick === MAX_SETTLE_TICKS)
        throw new Stop(
          "UNCONFIRMED",
          "Clockify did not confirm some entries in time. Continue the import later; they are read back first.",
        );
      for (const [key, { row, target }] of uncertain) {
        await runtime.fence();
        const item = await readReceipt(storage, key);
        if (!item) throw LEASE_LOST();
        const receipt = item.value;
        if (
          receipt.state !== "sending" &&
          receipt.state !== "possibly-committed"
        ) {
          uncertain.delete(key);
          done++;
          continue;
        }
        const age = runtime.now() - (receipt.sentAt ?? 0);
        if (age < UNCERTAIN_CREATE_SETTLE_MS) continue;
        let found: { id: string } | undefined;
        try {
          found = await destination.findEntry(target);
        } catch {
          continue;
        }
        if (found) {
          await save(
            key,
            { ...receipt, state: "created", targetId: found.id },
            item.revision,
          );
          refusedInARow.length = 0;
          uncertain.delete(key);
          done++;
        } else if (age >= UNCERTAIN_CREATE_SETTLE_MS + ABSENCE_CONFIRM_MS) {
          const revision = await save(
            key,
            { ...receipt, state: "pending" },
            item.revision,
          );
          const result = await send(
            row,
            target,
            key,
            { ...receipt, state: "pending" },
            revision,
          );
          if (result !== "uncertain") {
            uncertain.delete(key);
            done++;
          }
        }
      }
      if (uncertain.size) await runtime.sleep(SETTLE_TICK_MS);
    }
  }

  try {
    if (plan.blockers.length)
      throw new Stop(
        "MAPPING_BLOCKED",
        plan.blockers.map((b) => b.message).join(" "),
      );
    await report("Writing entries without a project.");
    const plain = new Map<string, { row: PlannedRow; target: EntryBody }>();
    for (const row of plan.plain) await write(row, plain);
    await settle(plain);
    for (const stream of plan.streams) {
      const rates = needsRates(stream, plan.costRates);
      for (const segment of stream.segments) {
        const projectId = await project(segment.rows[0]!);
        if (rates && projectId)
          await destination.setMemberRates(projectId, stream.userId, {
            hourlyCents:
              segment.billableCents > 0 ? segment.billableCents : null,
            costCents: plan.costRates ? segment.costCents : null,
          });
        const uncertain = new Map<
          string,
          { row: PlannedRow; target: EntryBody }
        >();
        for (const row of segment.rows) await write(row, uncertain);
        await settle(uncertain);
        await report("Writing entries by rate period.");
      }
    }
    for (const { stream, hourlyCents, costCents } of finalRates(
      plan,
      migration.preRates ?? {},
    ).values()) {
      const projectId = await project(stream.segments[0]!.rows[0]!);
      if (projectId)
        await destination.setMemberRates(projectId, stream.userId, {
          hourlyCents,
          costCents,
        });
    }
    await report("The import is complete.");
    return { status: "imported", written: done };
  } catch (error) {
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
 * description and, where Clockify shows it, the hourly rate. Refused rows are left out of both totals. An entry deleted
 * in Clockify is reported missing and its receipt allows the next import to write it again.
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
    const key = receiptKey(
      migration.source,
      migration.accountId,
      "entry",
      row.entry.id,
    );
    const item = await readReceipt(runtime.storage, key);
    const receipt = item?.value;
    if (receipt?.state === "refused") {
      refused++;
      continue;
    }
    const source = row.entry;
    const rate = source.billable ? (source.billableRateCents ?? 0) : 0;
    expected.seconds += seconds(source);
    expected.billableCents += billableCents(source);
    if (receipt?.state !== "created" || !receipt.targetId || !item) {
      issue({
        sourceId: source.id,
        field: "written",
        expected: "created",
        actual: receipt?.state ?? "none",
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
      await writeReceipt(
        runtime.storage,
        key,
        { ...receipt, state: "pending", reason: "RECONCILIATION_MISSING" },
        item.revision,
      );
      continue;
    }
    compared++;
    const target = body(row, await projectOf(runtime.storage, migration, row));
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
      expected.seconds === actual.seconds &&
      expected.billableCents === actual.billableCents
        ? "passed"
        : "failed",
    at: runtime.now(),
    compared,
    refused,
    missing,
    ratesNotShown,
    expected: totals(expected),
    actual: totals(actual),
    issueCount,
    issues,
  };
}
