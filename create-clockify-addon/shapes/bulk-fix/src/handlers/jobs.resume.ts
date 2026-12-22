import type { JobHandler } from "../generated/handlers.js";
import { RUNS, unfinished, type Run } from "../lib/runs.js";
import { stored } from "../lib/stored.js";

/** Go on with the oldest fix that stopped before its end, for example because the process ended. */
const handler: JobHandler<"jobs.resume"> = async (ctx) => {
  const [run] = (await stored<Run>(ctx.storage, RUNS))
    .filter(unfinished)
    .sort((a, b) => a.startedAt - b.startedAt);
  if (!run) return { resumed: null };
  // A fix that still runs refuses the start.
  const started = await ctx.jobs.start("fix", { subjectId: run.id });
  return { resumed: run.id, status: started.status };
};
export default handler;
