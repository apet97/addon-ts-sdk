import { forEachRecord } from "@apet97/clockify-addon-sdk/define";
import type { Context } from "../generated/context.js";
import { batch, exportMessage } from "./destination.js";
import { people } from "./people.js";
import {
  allPeriods,
  changedIn,
  digestsOf,
  flagChange,
  readPeriod,
  runsOf,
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
  const sent = await ctx.deliver(
    "payroll",
    exportMessage(destination, body, attempt),
  );
  await ctx.fence();
  const at = ctx.now();
  const result = await update(ctx.storage, start, (current) => {
    if (current?.export?.attempt !== attempt) return "stale";
    // Nobody has the batch after all, so a change that came while it was sent is one before any export. Without the
    // flag, the next look at the time finds it and reopens the week.
    const kept: Period = { ...current, changedAfterExport: undefined };
    const refused = (reason: string): Period => ({
      ...kept,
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
          ...kept,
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

/** The digest of a person's time in one period now, "" for a person who has none. */
async function digestNow(
  clockify: Parameters<typeof lineOf>[0],
  start: string,
  userId: string,
): Promise<string> {
  const line = await lineOf(clockify, start, { id: userId, name: "" });
  return line.digest === EMPTY ? "" : line.digest;
}

/**
 * Read the period of each person whose time differs again, by itself. The read of half a year has several pages. When
 * somebody deletes an entry in between, an entry of another week moves to the page before and is on neither, so that week
 * looks changed. A person whose second read fails is not compared.
 */
async function readAgain(
  clockify: Parameters<typeof lineOf>[0],
  period: Period,
  digests: Map<string, string>,
): Promise<void> {
  const changed = changedIn(period, digests);
  for (const [userId] of changed) digests.delete(userId);
  await forEachRecord(changed, async ([userId]) => {
    digests.set(userId, await digestNow(clockify, period.start, userId));
  });
}

/** After a time entry event, compare that person's time in the entry's period with the period's line. */
export async function entryChanged(ctx: Reader, start: string, userId: string) {
  let checked: Period | string;
  // A read that the period has overtaken proves nothing, so it is done again.
  do {
    const period = await readPeriod(ctx.storage, start);
    if (!period || period.stage === "preparing" || period.stage === "changed")
      return;
    checked = await recheck(
      ctx.storage,
      period,
      new Map([[userId, await digestNow(ctx.clockify, start, userId)]]),
      ctx.now(),
    );
  } while (checked === "superseded");
}

/**
 * Every hour: compare each watched period with Clockify, which catches lost and out-of-order deliveries, and
 * start again any preparation or export whose run stopped. A person whose time Clockify does not give is not compared:
 * the others are, an export that was not sent waits, and the run ends as failed.
 */
export async function reconcileJob(ctx: Context["jobs.reconcile"]) {
  const periods = (await allPeriods(ctx.storage)).slice(0, WATCHED_PERIODS);
  let flagged = 0;
  const errors: unknown[] = [];
  for (const period of periods)
    if (period.stage === "preparing") await startPrepare(ctx.jobs, period);
  const watched = periods.filter(
    ({ stage }) => stage !== "preparing" && stage !== "changed",
  );
  let done = 0;
  for (const run of runsOf(watched)) {
    await ctx.progress({
      done,
      total: watched.length,
      message: "Checking periods",
    });
    const read = await readLines(
      ctx.clockify,
      run.map(({ start }) => start),
    );
    if (read.unread.size) errors.push(read.error);
    for (const period of run) {
      const digests = digestsOf(period, read.lines.get(period.start)!);
      for (const userId of read.unread) digests.delete(userId);
      let complete = !read.unread.size;
      try {
        await readAgain(ctx.clockify, period, digests);
      } catch (error) {
        errors.push(error);
        complete = false;
      }
      await ctx.fence();
      const checked = await recheck(ctx.storage, period, digests, ctx.now());
      if (typeof checked !== "string") flagged++;
      const current: Period | undefined =
        typeof checked === "string" ? period : checked;
      if (
        current.stage === "confirmed" &&
        current.export &&
        current.export.status !== "refused" &&
        // Before it sends, an export compares everybody's time. After that it only asks for the answer.
        !(current.export.status === "queued" && !complete)
      )
        await startExport(ctx.jobs, current);
    }
    done += run.length;
  }
  if (errors.length) throw errors[0];
  return { periods: periods.length, flagged };
}
