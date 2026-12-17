import type { ActionHandler } from "../generated/handlers.js";
import { database, newest } from "../lib/imports.js";

const handler: ActionHandler<"components.import.actions.start"> = async (
  ctx,
) => {
  const waiting = (
    await newest(
      database(ctx.db),
      { workspaceId: ctx.workspaceId, addonId: ctx.addonId },
      1,
      ["previewed", "importing", "failed"],
    )
  ).at(0);
  if (!waiting)
    return {
      status: "nothing",
      message: "No import waits to start. Preview a file first.",
    };
  const started = await ctx.jobs.start("import", {
    subjectId: waiting.importId,
  });
  return started.status === "started"
    ? { status: "started", importId: waiting.importId }
    : { status: "refused", reason: started.reason };
};
export default handler;
