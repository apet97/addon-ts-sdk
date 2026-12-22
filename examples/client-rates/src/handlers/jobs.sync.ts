import type { JobHandler } from "../generated/handlers.js";
import { lastRun, saveRun } from "../lib/store.js";
import { syncProjects } from "../lib/sync.js";

/** The add-on's own writes come back as events, so a run seldom needs more than two passes. */
const MAX_PASSES = 5;

/** The only place that writes to Clockify. One run at a time works in a workspace, so no two decisions cross. */
const handler: JobHandler<"jobs.sync"> = async (ctx) => {
  const asked = async () => (await lastRun(ctx.db, ctx.workspaceId)).asked;
  let complete = false;
  try {
    let settled = false;
    for (let pass = 0; pass < MAX_PASSES && !settled; pass++) {
      const before = await asked();
      await syncProjects(ctx);
      settled = (await asked()) === before;
    }
    // Every pass ended, so each project was read. A wish that is still open waits for the next run.
    complete = true;
  } finally {
    await ctx.fencedAtomic([saveRun(ctx.workspaceId, ctx.now(), complete)]);
  }
};
export default handler;
