import { jobFenceErrorOf } from "@apet97/clockify-addon-sdk/jobs";
import type { SqlDatabase } from "@apet97/clockify-addon-sdk/stores/sql";
import { policy } from "@apet97/clockify115-sdk/behavior";
import { runWrite } from "@apet97/clockify115-sdk/write-outcome";
import type { Context } from "../generated/context.js";
import type { JobHandler } from "../generated/handlers.js";
import {
  existingEntries,
  FAILURES,
  failureText,
  findEntries,
  ImportFailure,
  sameEntry,
  type ListedEntry,
} from "../lib/clockify.js";
import {
  database,
  importStatus,
  moveImport,
  recordExisting,
  recordRow,
  rowsWith,
  type ImportRef,
  type WriteRow,
} from "../lib/imports.js";
import { MAX_ROWS, PAGE_SIZE } from "../lib/rows.js";

const MAX_SENDS_PER_ROW = policy.addon.csvAttempts;
const MAX_PAGES = Math.ceil((MAX_ROWS * MAX_SENDS_PER_ROW) / PAGE_SIZE);
const SETTLE_TICK_MS = policy.addon.csvTick;
/** The add-on sends at most one page of creates per second, well below Clockify's limit of 50 requests per second, because a create that gets a 429 with another body than Clockify's own is not sent again. */
const PAGE_INTERVAL_MS = 1_000;
const WAIT_TICK_MS = 20;
const delay = (ms: number) => new Promise((done) => setTimeout(done, ms));
const MAX_SETTLE_TICKS = policy.addon.csvTicks;
/** How long the job looks for the entry of a row whose create Clockify may have applied, before it leaves the row unresolved. */
const LOOK_FOR_MS = policy.lag.uncertainCreate + policy.lag.absence;
const REFUSALS: Readonly<Record<string, string>> = {
  auth: "Clockify does not let the add-on add time for this user.",
  validation: "Clockify refused the entry as not valid.",
  "not-found": "Clockify did not find the user, project, task or tag.",
  conflict: "Clockify refused the entry because of a conflict.",
};
/** The one refusal that proves the add-on sent nothing: the request failed before it left the add-on. */
const NOT_SENT = "not-sent";
/** Clockify refused every send for its own rate limit, which it answers before applying a write: nothing was applied. */
const RATE_LIMITED = "rate-limited";
/** The causes of a create that got no answer, or a 5xx: Clockify can be down. */
const NO_ANSWER = new Set(["timeout", "io", "server-error"]);
/** The cause of a create that Clockify answered with another error, before its HTTP status. */
const REPLIED = "replied:";

type Ctx = Context["jobs.import"];

/** The store for this run: each statement commits only in a transaction that checks the job's ownership. */
function owned(ctx: Ctx): SqlDatabase {
  return {
    dialect: database(ctx.db).dialect,
    run: async (statement) => (await ctx.fencedAtomic([statement]))[0] ?? [],
    atomic: (statements) => ctx.fencedAtomic(statements),
  };
}

/**
 * Send the create. Clockify's own rate-limit refusal ("Too many requests") comes before the entry is stored, so
 * `runWrite` sends it again after a pause, up to 10 times, and `ctx.clockify` checks the job's fence before each send.
 * No other answer after dispatch proves that Clockify did not apply it: a 429 with another body is uncertain like a lost
 * answer. Only a failure before dispatch or that refusal is a refusal to send again.
 */
async function create(ctx: Ctx, { entry }: WriteRow) {
  const { tagIds, ...body } = entry;
  const outcome = await runWrite(() =>
    ctx.clockify.timeEntries.createForUser({
      ...body,
      ...(tagIds && { tagIds: [...tagIds] }),
    }),
  );
  if (outcome.status === "possibly-committed")
    return {
      status: outcome.status,
      cause:
        outcome.cause === "error-reply"
          ? `${REPLIED}${outcome.statusCode}`
          : outcome.cause,
    };
  if (outcome.status !== "refused") return outcome;
  const fenced = jobFenceErrorOf(outcome.error);
  if (fenced) throw fenced;
  return outcome;
}

/**
 * The ledger key of the row's next send. Each attempt has its own key, and a later attempt may send only when every
 * earlier attempt of the row is known not applied (never sent, or refused by Clockify's rate limit on every send). Otherwise the job keeps working on the earliest
 * other attempt: it reads back an uncertain one and never sends it again.
 */
async function sendKey(ctx: Ctx, row: WriteRow): Promise<string> {
  for (let attempt = 1; attempt < row.attempt; attempt++) {
    const key = `${row.rowNumber}/${attempt}`;
    const earlier = await ctx.store.getRow(ctx.subjectId, key);
    if (
      earlier &&
      !(
        earlier.status === "refused" &&
        (earlier.reason === NOT_SENT || earlier.reason === RATE_LIMITED)
      )
    )
      return key;
  }
  return `${row.rowNumber}/${row.attempt}`;
}

/**
 * Mark the rows whose entry came to Clockify after the preview: a person added it, or another import of the same rows
 * did. A row whose entry came with another end is not valid any more. A row that this import may have sent keeps its
 * outcome from the ledger.
 */
async function markExisting(ctx: Ctx, ref: ImportRef): Promise<void> {
  const db = owned(ctx);
  const unsent: WriteRow[] = [];
  for (const row of await rowsWith(db, ref, "pending", MAX_ROWS)) {
    const sent = await ctx.store.getRow(ctx.subjectId, await sendKey(ctx, row));
    if (!sent || (sent.status === "pending" && sent.attempt === "unsent"))
      unsent.push(row);
  }
  const existing = await existingEntries(
    ctx.clockify.timeEntries,
    unsent.map(({ entry }) => entry),
  );
  await recordExisting(
    db,
    ref,
    unsent.flatMap((row) => {
      const found = existing(row.entry);
      return found ? [{ row, found }] : [];
    }),
  );
}

/** What an error answer says about a row that stays unknown. The answer does not prove that nothing was stored. */
function replyProblem(reason: string): string | undefined {
  if (!reason.startsWith(REPLIED)) return undefined;
  const status = reason.slice(REPLIED.length);
  return `Clockify answered with an error (HTTP ${status}).${status === "400" ? " A required custom field can be the reason: the import does not fill custom fields." : ""}`;
}

type Attempt =
  | { readonly kind: "done" }
  | { readonly kind: "stop"; readonly message: string }
  | {
      readonly kind: "uncertain";
      readonly due: number;
      readonly since: number;
      readonly noAnswer: boolean;
    };

async function attempt(
  ctx: Ctx,
  ref: ImportRef,
  row: WriteRow,
): Promise<Attempt> {
  const db = owned(ctx);
  const key = await sendKey(ctx, row);
  const result = await ctx.processRow<ListedEntry>({
    rowKey: key,
    marker: key,
    send: () => create(ctx, row),
    settlementMs: policy.lag.uncertainCreate,
    readBack: async (_marker, prior) => {
      const found = sameEntry(
        await findEntries(ctx.clockify.timeEntries, row.entry),
        row.entry,
      );
      if (found.kind === "one") return { status: "found", value: found.entry };
      // An entry can appear later, so an empty list never proves that Clockify did not store it. The row keeps the cause
      // of its send.
      return { status: "possibly-committed", cause: prior.reason };
    },
  });
  switch (result.status) {
    case "created":
      await recordRow(db, ref, row, "created", { entryId: result.targetId });
      return { kind: "done" };
    case "possibly-committed":
      await recordRow(db, ref, row, "uncertain", {
        problem: replyProblem(result.reason),
      });
      return {
        kind: "uncertain",
        since: result.updatedAt,
        due: Math.max(
          result.updatedAt + policy.lag.uncertainCreate,
          ctx.store.now() + policy.lag.uncertainCreate,
        ),
        noAnswer: NO_ANSWER.has(result.reason),
      };
    case "refused":
      if (result.reason === RATE_LIMITED) {
        // Nothing was applied: a later run sends the row again under its next attempt key.
        await recordRow(db, ref, row, "pending", { attempt: row.attempt + 1 });
        return { kind: "stop", message: FAILURES["rate-limited"] };
      }
      if (result.reason === NOT_SENT) {
        if (row.attempt < MAX_SENDS_PER_ROW) {
          await recordRow(db, ref, row, "pending", {
            attempt: row.attempt + 1,
          });
          return { kind: "stop", message: FAILURES.unavailable };
        }
        await recordRow(db, ref, row, "rejected", {
          problem: `The add-on could not send the entry in ${MAX_SENDS_PER_ROW} attempts.`,
        });
        return { kind: "done" };
      }
      await recordRow(db, ref, row, "rejected", {
        problem:
          REFUSALS[result.reason] ??
          `Clockify refused the entry. Reason: ${result.reason}.`,
      });
      return { kind: "done" };
  }
}

/** The message for rows that Clockify may have added and that the job could not match to exactly one entry. */
function unresolvedText(rows: readonly number[]) {
  const named =
    rows.length === 1 ? `row ${rows[0]}` : `rows ${rows.join(", ")}`;
  return `Clockify may have added ${named}, but the add-on did not find exactly one matching entry. It does not send ${rows.length === 1 ? "this row" : "these rows"} again. Check the entries in Clockify, then press Start to look for them again. To import the rows that Clockify does not have, preview the same file again and press Start.`;
}

async function importRows(ctx: Ctx) {
  const db = owned(ctx);
  const ref = {
    workspaceId: ctx.workspaceId,
    addonId: ctx.addonId,
    importId: ctx.subjectId,
  };
  if (
    !(await moveImport(
      db,
      ref,
      ["previewed", "importing", "failed"],
      "importing",
    ))
  )
    return { status: "skipped" };
  const due = new Map<number, number>();
  const unresolved = new Set<number>();
  let down = false;
  try {
    await markExisting(ctx, ref);
    for (let step = 0; step < MAX_PAGES + MAX_SETTLE_TICKS; step++) {
      if ((await importStatus(db, ref)) !== "importing")
        return { status: "stopped" };
      const pending = await rowsWith(db, ref, "pending", PAGE_SIZE);
      // The rows that were not sent yet keep waiting, and Start sends them.
      if (down && pending.length) throw new ImportFailure(FAILURES.unavailable);
      const uncertain = pending.length
        ? []
        : (await rowsWith(db, ref, "uncertain", MAX_ROWS)).filter(
            ({ rowNumber }) => !unresolved.has(rowNumber),
          );
      if (!pending.length && !uncertain.length) {
        if (unresolved.size) {
          await moveImport(
            db,
            ref,
            ["importing"],
            "failed",
            unresolvedText([...unresolved].sort((a, b) => a - b)),
          );
          return { status: "unresolved", rows: unresolved.size };
        }
        await moveImport(db, ref, ["importing"], "completed");
        return { status: "completed" };
      }
      const now = ctx.store.now();
      const rows = [
        ...pending,
        ...uncertain.filter(
          ({ rowNumber }) => (due.get(rowNumber) ?? now) <= now,
        ),
      ];
      const results = await Promise.all(
        rows.map(async (row) => ({
          rowNumber: row.rowNumber,
          result: await attempt(ctx, ref, row),
        })),
      );
      let stop: string | undefined;
      results.forEach(({ rowNumber, result }, index) => {
        due.delete(rowNumber);
        if (result.kind === "stop") stop ??= result.message;
        if (result.kind !== "uncertain") return;
        // A row sent in this step has not been looked for yet, however long another row of the page took.
        if (
          index >= pending.length &&
          ctx.store.now() - result.since >= LOOK_FOR_MS
        )
          unresolved.add(rowNumber);
        else due.set(rowNumber, result.due);
      });
      if (stop !== undefined) throw new ImportFailure(stop);
      down = results.every(
        ({ result }) => result.kind === "uncertain" && result.noAnswer,
      );
      if (!pending.length) await delay(SETTLE_TICK_MS);
      else
        while (ctx.store.now() < now + PAGE_INTERVAL_MS)
          await delay(WAIT_TICK_MS);
    }
    throw new ImportFailure(
      "Clockify did not confirm some rows in time. Press Start to check them again.",
    );
  } catch (error) {
    const fenced = jobFenceErrorOf(error);
    if (fenced) throw fenced;
    const message = await failureText(error);
    await moveImport(
      db,
      ref,
      ["importing"],
      "failed",
      message ?? "The import stopped because of an error in the add-on.",
    );
    if (message === undefined) throw error;
    return { status: "failed" };
  }
}

const handler: JobHandler<"jobs.import"> = async (ctx) => {
  const result = await importRows(ctx);
  // The next import can start only after this job, and it looks for the new entries in Clockify's list.
  await ctx.sleep(policy.lag.newEntry);
  return result;
};
export default handler;
