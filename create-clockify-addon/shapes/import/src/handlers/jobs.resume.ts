import type { JobHandler } from "../generated/handlers.js";
import { database, newest } from "../lib/imports.js";

const handler: JobHandler<"jobs.resume"> = async (ctx) => {
  const stopped = (
    await newest(
      database(ctx.db),
      { workspaceId: ctx.workspaceId, addonId: ctx.addonId },
      1,
      ["importing"],
    )
  ).at(0);
  if (!stopped) return { resumed: null };
  const started = await ctx.jobs.start("import", {
    subjectId: stopped.importId,
  });
  return { resumed: stopped.importId, status: started.status };
};
export default handler;
