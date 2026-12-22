import type { Context } from "../generated/context.js";
import { batch, exportMessage } from "./destination.js";
import { people } from "./people.js";
import {
  allPeriods,
  flagChange,
  readPeriod,
  sendAttempted,
  SYSTEM,
  update,
  type Line,
  type Period,
} from "./periods.js";
import { combine, EMPTY, lineOf, linesOf } from "./time.js";
import { startExport, startPrepare } from "./workflow.js";

type Job = Context["jobs.export"];
type Reader = Pick<Context["webhooks.entries"], "clockify" | "storage" | "now">;

/** Periods older than this many weeks are not checked again. */
const WATCHED_PERIODS = 26;

/** Compare a period with the time in Clockify now, and flag it if they differ. */
async function recheck(
  storage: Reader["storage"],
  start: string,
  digest: string,
  now: number,
) {
  return update(storage, start, (current) =>
    current ? flagChange(current, digest, now) : "gone",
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
 * period as sending, and gives the batch to `ctx.deliver`: a run that resumes after a crash or a lost answer asks the
 * payroll system for the batch instead of sending it again. A batch that has to wait and never arrived is queued again,
 * so the next run checks the time before it sends.
 */
export async function exportJob(ctx: Job) {
  const { start, attempt } = ctx.data as { start: string; attempt: number };
  let period = await readPeriod(ctx.storage, start);
  if (period?.stage !== "confirmed" || period.export?.attempt !== attempt)
    return "stale";
  if (period.export.status === "queued") {
    const digest = combine(await linesOf(ctx.clockify, start));
    await ctx.fence();
    if (digest !== period.digest) {
      await recheck(ctx.storage, start, digest, ctx.now());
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
  const sent = await ctx.deliver(
    "payroll",
    exportMessage(destination, body, attempt),
  );
  await ctx.fence();
  const at = ctx.now();
  const result = await update(ctx.storage, start, (current) => {
    if (current?.export?.attempt !== attempt) return "stale";
    const refused = (reason: string): Period => ({
      ...current,
      export: { attempt, status: "refused", reason, at },
      history: [
        ...current.history,
        { event: "export-refused", by: SYSTEM, at, detail: reason },
      ],
    });
    switch (sent.status) {
      case "delivered":
        return {
          ...current,
          stage: "exported",
          export: { attempt, status: "sent", at },
          history: [...current.history, { event: "exported", by: SYSTEM, at }],
        };
      case "refused":
        return refused(sent.reason);
      case "waiting":
        if (sent.until === null) return refused(sent.reason);
        if (sent.mayHaveArrived) return "sending";
        return {
          ...current,
          export: { attempt, status: "queued", reason: sent.reason, at },
        };
      case "unknown":
        return current.export.status === "uncertain"
          ? "uncertain"
          : {
              ...current,
              export: { attempt, status: "uncertain", reason: sent.reason, at },
              history: [
                ...current.history,
                {
                  event: "export-uncertain",
                  by: SYSTEM,
                  at,
                  detail: sent.reason,
                },
              ],
            };
    }
  });
  return typeof result === "string" ? result : sent.status;
}

/** After a time entry event, compare that person's time in the entry's period with the period's line. */
export async function entryChanged(ctx: Reader, start: string, userId: string) {
  const period = await readPeriod(ctx.storage, start);
  if (!period || period.stage === "preparing" || period.stage === "changed")
    return;
  const line = await lineOf(ctx.clockify, start, { id: userId, name: "" });
  const others = period.lines.filter((item) => item.userId !== userId);
  const lines: Line[] = line.digest === EMPTY ? others : [...others, line];
  await recheck(ctx.storage, start, combine(lines), ctx.now());
}

/**
 * Every hour: compare each watched period with Clockify, which catches lost and out-of-order deliveries, and
 * start again any preparation or export whose run stopped.
 */
export async function reconcileJob(ctx: Context["jobs.reconcile"]) {
  const periods = (await allPeriods(ctx.storage)).slice(0, WATCHED_PERIODS);
  let flagged = 0;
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
    const digest = combine(await linesOf(ctx.clockify, period.start));
    await ctx.fence();
    const checked = await recheck(ctx.storage, period.start, digest, ctx.now());
    if (typeof checked !== "string") flagged++;
    const current: Period | undefined =
      typeof checked === "string" ? period : checked;
    if (
      current.stage === "confirmed" &&
      current.export &&
      current.export.status !== "refused"
    )
      await startExport(ctx.jobs, current);
  }
  return { periods: periods.length, flagged };
}
