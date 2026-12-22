import type { SqlDatabase } from "@apet97/clockify-addon-sdk/stores/sql";
import type { Context } from "../generated/context.js";
import type { JobHandler } from "../generated/handlers.js";
import { readFailure, readNames, readWeek } from "../lib/clockify.js";
import { MAX_SENDS, send } from "../lib/delivery.js";
import {
  countSend,
  database,
  MAX_BUILD_ATTEMPTS,
  readSettings,
  recordSend,
  reports,
  storeBuild,
  trim,
  unsent,
  type Built,
  type Installation,
  type Saved,
} from "../lib/store.js";
import { summarize, type Summary } from "../lib/summary.js";
import { dueWeek, weekStartOf } from "../lib/weeks.js";

const KEEP_REPORTS = 104;
const SENDS_PER_RUN = 8;

type Ctx = Context["jobs.report"];

/** The store for this run's writes: each statement commits only in a transaction that checks the job's ownership. */
function owned(ctx: Ctx): SqlDatabase {
  return {
    dialect: database(ctx.db).dialect,
    run: async (statement) => (await ctx.fencedAtomic([statement]))[0] ?? [],
    atomic: (statements) => ctx.fencedAtomic(statements),
  };
}

async function build(
  ctx: Ctx,
  saved: Saved,
  week: Summary["week"],
): Promise<Built> {
  try {
    const names = await readNames(ctx.clockify);
    const report = await readWeek(
      ctx.clockify,
      week,
      saved.projects.map(({ id }) => id),
      ctx.fence,
    );
    return {
      status: "ready",
      summary: summarize({ workspaceId: ctx.workspaceId, week, report, names }),
      delivery: saved.destination.kind === "url" ? "pending" : "none",
    };
  } catch (error) {
    const failure = await readFailure(error);
    if (!failure) throw error;
    switch (failure.kind) {
      case "refused":
        return { status: "forbidden", refusal: failure.refusal };
      case "failed":
        return { status: "failed", problem: failure.problem };
    }
  }
}

async function buildDue(
  ctx: Ctx,
  db: SqlDatabase,
  installation: Installation,
  saved: Saved,
) {
  let workspace;
  try {
    workspace = await ctx.clockify.workspaces.get();
  } catch (error) {
    const failure = await readFailure(error);
    if (!failure) throw error;
    return { status: "unread", failure } as const;
  }
  const weekStart = weekStartOf(workspace.workspaceSettings);
  const { day, hour, timeZone } = saved;
  const week = {
    ...dueWeek({ weekStart, day, hour, timeZone }, ctx.store.now()),
    weekStart,
  };
  const newest = (await reports(db, installation, 1)).at(0);
  if (newest && newest.week.firstDay >= week.firstDay) {
    const retry =
      newest.week.firstDay === week.firstDay &&
      newest.outcome.status === "failed" &&
      newest.outcome.attempts < MAX_BUILD_ATTEMPTS;
    if (!retry) return { status: "current", week: week.firstDay } as const;
  }
  const built = await build(ctx, saved, week);
  const stored = await storeBuild(
    owned(ctx),
    installation,
    week,
    crypto.randomUUID(),
    built,
  );
  return {
    status: stored ? built.status : "current",
    week: week.firstDay,
  } as const;
}

async function deliver(
  ctx: Ctx,
  db: SqlDatabase,
  installation: Installation,
  saved: Saved,
) {
  const results: string[] = [];
  for (const report of await unsent(db, installation, SENDS_PER_RUN)) {
    const { destination } = saved;
    if (destination.kind === "none" || report.sends >= MAX_SENDS) {
      await recordSend(
        owned(ctx),
        installation,
        report.firstDay,
        report.sends,
        destination.kind === "none"
          ? { delivery: "none" }
          : {
              delivery: "failed",
              problem: `The add-on sent the report ${MAX_SENDS} times and recorded no answer.`,
            },
      );
      continue;
    }
    if (!(await countSend(owned(ctx), installation, report))) continue;
    await ctx.fence();
    const state = await send(
      ctx.outside.receiver,
      destination.url,
      saved.secret,
      report,
    );
    await recordSend(
      owned(ctx),
      installation,
      report.firstDay,
      report.sends + 1,
      state,
    );
    results.push(state.delivery);
  }
  return results;
}

const handler: JobHandler<"jobs.report"> = async (ctx) => {
  const db = database(ctx.db);
  const installation = { workspaceId: ctx.workspaceId, addonId: ctx.addonId };
  const saved = await readSettings(db, installation);
  if (!saved) return { status: "not-configured" };
  const built = await buildDue(ctx, db, installation, saved);
  const sent = await deliver(ctx, db, installation, saved);
  await trim(owned(ctx), installation, KEEP_REPORTS);
  return { status: "done", built, sent };
};
export default handler;
