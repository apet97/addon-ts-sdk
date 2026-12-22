import type { ActionHandler } from "../generated/handlers.js";
import { database, importStatus, newest } from "../lib/imports.js";

const BUSY = {
  previewed: "This import starts already.",
  importing: "This import runs already.",
  failed:
    "The import job still stops after the failure. Press Start again in a few seconds.",
} as const;
const ENDED = {
  completed: "This import is complete.",
  cancelled: "This import is cancelled. Preview the file again to import it.",
} as const;
const EARLIER_RUNS =
  "An earlier import still runs. Press Start again when it has ended.";

/** Start the import that the page shows: its rows are those that the person checked. */
const handler: ActionHandler<"components.import.actions.start"> = async (
  ctx,
) => {
  const db = database(ctx.db);
  const installation = { workspaceId: ctx.workspaceId, addonId: ctx.addonId };
  const { importId } = ctx.body;
  const status = await importStatus(db, { ...installation, importId });
  if (!status) {
    const newer = (await newest(db, installation, 1)).at(0);
    return {
      status: "nothing",
      message: newer
        ? `Nothing was imported. ${newer.previewedBy} previewed a newer file, and it replaced this one. This page now shows the newer file.`
        : "This preview is gone. Preview the file again.",
    };
  }
  if (status === "completed" || status === "cancelled")
    return { status: "nothing", message: ENDED[status] };
  // An import that did not end goes first: a later one looks in Clockify for the entries that it added.
  const unfinished = (await newest(db, installation, 1, ["importing"])).at(0);
  const subjectId = unfinished?.importId ?? importId;
  const earlier = subjectId !== importId;
  const started = await ctx.jobs.start("import", { subjectId });
  if (started.status === "started")
    return earlier
      ? {
          status: "earlier",
          importId: subjectId,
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
