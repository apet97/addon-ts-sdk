import type { LifecycleHandler } from "../generated/handlers.js";
import { projections } from "../generated/projections.js";

/** Read the entries from before the installation now, not at the next hourly run. */
const handler: LifecycleHandler<"lifecycle.installed"> = async (ctx) => {
  const { job } = projections.entries;
  await ctx.jobs.start(job, { subjectId: job });
};
export default handler;
