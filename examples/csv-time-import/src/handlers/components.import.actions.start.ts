import type { ActionHandler } from "../generated/handlers.js";
import { database, newest } from "../lib/imports.js";

const BUSY = {
  previewed: "The import starts.",
  importing: "The import runs.",
  failed:
    "The import job still stops after the failure. Press Start again in a few seconds.",
} as const;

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
  if (started.status === "started")
    return { status: "started", importId: waiting.importId };
  return {
    status: "refused",
    reason: started.reason,
    message:
      started.reason === "already-running"
        ? BUSY[waiting.status]
        : `The import did not start: ${started.reason}.`,
  };
};
export default handler;
