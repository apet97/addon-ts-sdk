import { setTimeout as delay } from "node:timers/promises";
import { JobFenceError } from "@apet97/clockify-addon-sdk/jobs";
import {
  ABSENCE_CONFIRM_MS,
  UNCERTAIN_CREATE_SETTLE_MS,
} from "@apet97/clockify115-sdk/lag";
import { runWrite } from "@apet97/clockify115-sdk/write-outcome";
import type { Context } from "../generated/context.js";
import type { JobHandler } from "../generated/handlers.js";
import {
  FAILURES,
  failureText,
  findEntry,
  ImportFailure,
  type ListedEntry,
} from "../lib/clockify.js";
import {
  database,
  importStatus,
  moveImport,
  recordRow,
  rowsWith,
  type ImportRef,
  type WriteRow,
} from "../lib/imports.js";
import { MAX_ROWS, PAGE_SIZE } from "../lib/rows.js";

const MAX_SENDS_PER_ROW = 3;
const RATE_LIMIT_WAITS = 5;
const DEFAULT_RATE_LIMIT_WAIT_MS = 1_000;
const MAX_RATE_LIMIT_WAIT_MS = 30_000;
const MAX_PAGES = Math.ceil((MAX_ROWS * MAX_SENDS_PER_ROW) / PAGE_SIZE);
const SETTLE_TICK_MS = 250;
const MAX_SETTLE_TICKS = 1_200;
const REFUSALS: Readonly<Record<string, string>> = {
  auth: "Clockify does not let the add-on add time for this user.",
  validation: "Clockify refused the entry as not valid.",
  "not-found": "Clockify did not find the user, project, task or tag.",
  conflict: "Clockify refused the entry because of a conflict.",
};
const STOPS: Readonly<Record<string, string>> = {
  "rate-limited": FAILURES["rate-limited"],
  "not-sent": FAILURES.unavailable,
};

type Ctx = Context["jobs.import"];

async function create(ctx: Ctx, { entry }: WriteRow) {
  const { tagIds, ...body } = entry;
  for (let waits = 0; ; waits++) {
    const outcome = await runWrite(() =>
      ctx.clockify.timeEntries.createForUser({
        ...body,
        ...(tagIds && { tagIds: [...tagIds] }),
      }),
    );
    if (
      outcome.status !== "refused" ||
      outcome.reason.kind !== "rate-limited" ||
      waits === RATE_LIMIT_WAITS
    )
      return outcome;
    await delay(
      Math.min(
        outcome.reason.retryAfterMs ?? DEFAULT_RATE_LIMIT_WAIT_MS,
        MAX_RATE_LIMIT_WAIT_MS,
      ),
    );
    await ctx.fence();
  }
}

async function attempt(
  ctx: Ctx,
  ref: ImportRef,
  row: WriteRow,
  due: Map<number, number>,
): Promise<string | undefined> {
  const db = database(ctx.db);
  const key = `${row.rowNumber}/${row.attempt}`;
  const result = await ctx.processRow<ListedEntry>({
    rowKey: key,
    marker: key,
    send: () => create(ctx, row),
    settlementMs: UNCERTAIN_CREATE_SETTLE_MS,
    readBack: async (_marker, sent) => {
      const found = await findEntry(
        (request) => ctx.clockify.timeEntries.listForUser(request),
        row.entry,
      );
      if (found) return { status: "found", value: found };
      const age = ctx.store.now() - sent.updatedAt;
      return {
        status: "absent",
        confirmed: age >= UNCERTAIN_CREATE_SETTLE_MS + ABSENCE_CONFIRM_MS,
      };
    },
  });
  due.delete(row.rowNumber);
  const next = { attempt: row.attempt + 1 };
  switch (result.status) {
    case "created":
      await recordRow(db, ref, row, "created", { entryId: result.targetId });
      return;
    case "possibly-committed":
      due.set(
        row.rowNumber,
        Math.max(
          result.updatedAt +
            UNCERTAIN_CREATE_SETTLE_MS +
            (result.reason === "absent" ? ABSENCE_CONFIRM_MS : 0),
          ctx.store.now() + UNCERTAIN_CREATE_SETTLE_MS,
        ),
      );
      await recordRow(db, ref, row, "uncertain");
      return;
    case "refused": {
      const stop = STOPS[result.reason];
      if (stop) {
        await recordRow(db, ref, row, "pending", next);
        return stop;
      }
      if (result.reason !== "absent")
        await recordRow(db, ref, row, "rejected", {
          problem:
            REFUSALS[result.reason] ??
            `Clockify refused the entry. Reason: ${result.reason}.`,
        });
      else if (row.attempt < MAX_SENDS_PER_ROW)
        await recordRow(db, ref, row, "pending", next);
      else
        await recordRow(db, ref, row, "rejected", {
          problem: `Clockify did not create the entry in ${MAX_SENDS_PER_ROW} attempts.`,
        });
      return;
    }
  }
}

const handler: JobHandler<"jobs.import"> = async (ctx) => {
  const db = database(ctx.db);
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
  try {
    for (let step = 0; step < MAX_PAGES + MAX_SETTLE_TICKS; step++) {
      if ((await importStatus(db, ref)) !== "importing")
        return { status: "stopped" };
      const pending = await rowsWith(db, ref, "pending", PAGE_SIZE);
      const uncertain = pending.length
        ? []
        : await rowsWith(db, ref, "uncertain", MAX_ROWS);
      if (!pending.length && !uncertain.length) {
        await moveImport(db, ref, ["importing"], "completed");
        return { status: "completed" };
      }
      const now = ctx.store.now();
      const stop = (
        await Promise.all(
          [
            ...pending,
            ...uncertain.filter(
              ({ rowNumber }) => (due.get(rowNumber) ?? now) <= now,
            ),
          ].map((row) => attempt(ctx, ref, row, due)),
        )
      ).find((message) => message !== undefined);
      if (stop !== undefined) throw new ImportFailure(stop);
      if (!pending.length) await delay(SETTLE_TICK_MS);
    }
    throw new ImportFailure(
      "Clockify did not confirm some rows in time. Press Start to check them again.",
    );
  } catch (error) {
    if (error instanceof JobFenceError) throw error;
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
};
export default handler;
