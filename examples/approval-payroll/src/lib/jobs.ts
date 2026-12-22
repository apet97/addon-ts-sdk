import type { Context } from "../generated/context.js";
import { batch, batchId, readBack, send } from "./destination.js";
import { people } from "./people.js";
import {
  allPeriods,
  digestsOf,
  flagChange,
  readPeriod,
  sendAttempted,
  SYSTEM,
  update,
  type Period,
} from "./periods.js";
import { combine, EMPTY, lineOf, linesOf, readLines } from "./time.js";
import { startExport, startPrepare } from "./workflow.js";

type Job = Context["jobs.export"];
type Reader = Pick<Context["webhooks.entries"], "clockify" | "storage" | "now">;

/** Periods older than this many weeks are not checked again. */
const WATCHED_PERIODS = 26;

/** Compare a period with the digests that Clockify's time has now, and flag it if they differ. */
async function recheck(
  storage: Reader["storage"],
  before: Period,
  digests: ReadonlyMap<string, string>,
  now: number,
) {
  return update(storage, before.start, (current) =>
    current ? flagChange(current, before, digests, now) : "gone",
  );
}

/** Snapshot a period for the preparation that asked for it. A newer preparation wins. */
export async function prepareJob(ctx: Context["jobs.prepare"]) {
  const { start, preparation } = ctx.data as {
    start: string;
    preparation: number;
  };
  const lines = await linesOf(ctx.clockify, start);
  await ctx.fence();
  const digest = combine(lines);
  const result = await update(ctx.storage, start, (current) => {
    if (current?.stage !== "preparing" || current.preparation !== preparation)
      return "superseded";
    return {
      ...current,
      stage: "open",
      lines,
      digest,
      history: [
        ...current.history,
        { event: "prepared", by: SYSTEM, at: ctx.now(), digest },
      ],
    };
  });
  return typeof result === "string" ? result : "prepared";
}

/**
 * Export one confirmed period for one attempt. It checks the time once more before the first send, marks the
 * period as sending, and sends through the job's row ledger: a run that resumes after a crash or a lost answer
 * reads the batch back from the payroll system instead of sending it again.
 */
export async function exportJob(ctx: Job) {
  const { start, attempt } = ctx.data as { start: string; attempt: number };
  let period = await readPeriod(ctx.storage, start);
  if (period?.stage !== "confirmed" || period.export?.attempt !== attempt)
    return "stale";
  if (period.export.status === "queued") {
    const lines = await linesOf(ctx.clockify, start);
    await ctx.fence();
    if (combine(lines) !== period.digest) {
      const digests = digestsOf(period, lines);
      await recheck(ctx.storage, period, digests, ctx.now());
      return "changed";
    }
    const marked = await update(ctx.storage, start, (current) =>
      current?.stage === "confirmed" &&
      current.export?.attempt === attempt &&
      current.export.status === "queued"
        ? {
            ...current,
            export: { attempt, status: "sending", at: ctx.now() },
            history: [
              ...current.history,
              { event: "sending", by: SYSTEM, at: ctx.now() },
            ],
          }
        : "stale",
    );
    if (typeof marked === "string") return marked;
    period = marked;
  }
  if (
    !period.export ||
    !sendAttempted(period) ||
    period.export.status === "sent"
  )
    return period.export?.status ?? "stale";
  const { destination } = await people(ctx.storage);
  const body = batch(ctx.workspaceId, period);
  const row = await ctx.processRow({
    rowKey: `attempt-${attempt}`,
    marker: batchId(ctx.workspaceId, start),
    send: () => send(ctx.outside.payroll, destination, body),
    readBack: (marker) => readBack(ctx.outside.payroll, destination, marker),
  });
  await ctx.fence();
  const at = ctx.now();
  const result = await update(ctx.storage, start, (current) => {
    if (current?.export?.attempt !== attempt) return "stale";
    switch (row.status) {
      case "created":
        return {
          ...current,
          stage: "exported",
          export: { attempt, status: "sent", at },
          history: [...current.history, { event: "exported", by: SYSTEM, at }],
        };
      case "refused":
        return {
          ...current,
          export: { attempt, status: "refused", reason: row.reason, at },
          history: [
            ...current.history,
            { event: "export-refused", by: SYSTEM, at, detail: row.reason },
          ],
        };
      case "possibly-committed":
        return current.export.status === "uncertain"
          ? "uncertain"
          : {
              ...current,
              export: { attempt, status: "uncertain", reason: row.reason, at },
              history: [
                ...current.history,
                {
                  event: "export-uncertain",
                  by: SYSTEM,
                  at,
                  detail: row.reason,
                },
              ],
            };
    }
  });
  return typeof result === "string" ? result : row.status;
}

/** After a time entry event, compare that person's time in the entry's period with the period's line. */
export async function entryChanged(ctx: Reader, start: string, userId: string) {
  let checked: Period | string;
  // A read that the period has overtaken proves nothing, so it is done again.
  do {
    const period = await readPeriod(ctx.storage, start);
    if (!period || period.stage === "preparing" || period.stage === "changed")
      return;
    const line = await lineOf(ctx.clockify, start, { id: userId, name: "" });
    const digest = line.digest === EMPTY ? "" : line.digest;
    checked = await recheck(
      ctx.storage,
      period,
      new Map([[userId, digest]]),
      ctx.now(),
    );
  } while (checked === "superseded");
}

/**
 * Every hour: compare each watched period with Clockify, which catches lost and out-of-order deliveries, and
 * start again any preparation or export whose run stopped. A person whose time Clockify does not give is not compared:
 * the others are, and the run ends as failed.
 */
export async function reconcileJob(ctx: Context["jobs.reconcile"]) {
  const periods = (await allPeriods(ctx.storage)).slice(0, WATCHED_PERIODS);
  let flagged = 0;
  const errors: unknown[] = [];
  for (const [done, period] of periods.entries()) {
    await ctx.progress({
      done,
      total: periods.length,
      message: "Checking periods",
    });
    if (period.stage === "preparing") {
      await startPrepare(ctx.jobs, period);
      continue;
    }
    if (period.stage === "changed") continue;
    const read = await readLines(ctx.clockify, period.start);
    const digests = digestsOf(period, read.lines);
    for (const userId of read.unread) digests.delete(userId);
    await ctx.fence();
    const checked = await recheck(ctx.storage, period, digests, ctx.now());
    if (typeof checked !== "string") flagged++;
    if (read.unread.size) {
      errors.push(read.error);
      continue;
    }
    const current: Period | undefined =
      typeof checked === "string" ? period : checked;
    if (
      current.stage === "confirmed" &&
      current.export &&
      current.export.status !== "refused"
    )
      await startExport(ctx.jobs, current);
  }
  if (errors.length) throw errors[0];
  return { periods: periods.length, flagged };
}
