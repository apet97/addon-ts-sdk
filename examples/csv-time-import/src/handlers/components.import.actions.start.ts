import type { ActionHandler } from "../generated/handlers.js";
import { database, newest } from "../lib/imports.js";

const BUSY = {
  previewed: "This import starts already.",
  importing: "This import runs already.",
  failed:
    "The import job still stops after the failure. Press Start again in a few seconds.",
} as const;
const EARLIER_RUNS =
  "An earlier import still runs. Press Start again when it has ended.";

const handler: ActionHandler<"components.import.actions.start"> = async (
  ctx,
) => {
  const db = database(ctx.db);
  const installation = { workspaceId: ctx.workspaceId, addonId: ctx.addonId };
  const waiting = (
    await newest(db, installation, 1, ["previewed", "importing", "failed"])
  ).at(0);
  if (!waiting)
    return {
      status: "nothing",
      message: "No import waits to start. Preview a file first.",
    };
  // An import that did not end goes first: a later one looks in Clockify for the entries that it added.
  const unfinished = (await newest(db, installation, 1, ["importing"])).at(0);
  const { importId, status } = unfinished ?? waiting;
  const earlier = importId !== waiting.importId;
  const started = await ctx.jobs.start("import", { subjectId: importId });
  if (started.status === "started")
    return earlier
      ? {
          status: "earlier",
          importId,
          message:
            "An earlier import had not ended, so it runs first. Press Start again when it has ended.",
        }
      : { status: "started", importId };
  if (started.reason === "already-running" && !earlier)
    return { status: "refused", message: BUSY[status] };
  if (["already-running", "open-subject-exists"].includes(started.reason))
    return { status: "refused", message: EARLIER_RUNS };
  // The page has a text for each other reason.
  return { status: "refused", reason: started.reason };
};
export default handler;
