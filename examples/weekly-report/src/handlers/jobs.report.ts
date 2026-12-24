import { forEachRecord } from "@apet97/clockify-addon-sdk/define";
import type { SqlDatabase } from "@apet97/clockify-addon-sdk/stores/sql";
import type { Context } from "../generated/context.js";
import type { JobHandler } from "../generated/handlers.js";
import { readFailure, readNames, readWeek } from "../lib/clockify.js";
import { reportMessage, sendState, signingSecret } from "../lib/delivery.js";
import {
  database,
  MAX_BUILD_ATTEMPTS,
  readSettings,
  recordRead,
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
    await recordRead(
      owned(ctx),
      installation,
      failure.kind === "refused"
        ? "Clockify did not let the add-on read the workspace."
        : failure.problem,
    );
    return { status: "unread", failure } as const;
  }
  if (saved.readProblem) await recordRead(owned(ctx), installation, undefined);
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

async function deliver(ctx: Ctx, db: SqlDatabase, installation: Installation) {
  const results: string[] = [];
  await forEachRecord(unsent(db, installation), async (report) => {
    // An admin can save other settings while the job sends, so each report goes out with those that are saved now.
    const saved = await readSettings(db, installation);
    const secret = await signingSecret(ctx);
    const state =
      saved?.destination.kind !== "url" || secret === undefined
        ? ({ delivery: "none" } as const)
        : sendState(
            await ctx.deliver("receiver", {
              ...reportMessage(saved.destination.url, secret, report),
              // Saving the settings again sends a report that the URL refused.
              attempt: saved.saves,
            }),
          );
    await recordSend(owned(ctx), installation, report.firstDay, state);
    if (state.delivery !== "none") results.push(state.delivery);
  });
  return results;
}

const handler: JobHandler<"jobs.report"> = async (ctx) => {
  const db = database(ctx.db);
  const installation = { workspaceId: ctx.workspaceId, addonId: ctx.addonId };
  const saved = await readSettings(db, installation);
  if (!saved) return { status: "not-configured" };
  const built = await buildDue(ctx, db, installation, saved);
  await trim(owned(ctx), installation, KEEP_REPORTS);
  const sent = await deliver(ctx, db, installation);
  return { status: "done", built, sent };
};
export default handler;
