import type { ActionHandler } from "../generated/handlers.js";
import { database, importStatus, moveImport } from "../lib/imports.js";

const CANCELLED = {
  previewed: "The preview is cancelled.",
  importing: "The import stops after the rows in progress.",
  failed: "The import is cancelled.",
} as const;

/** Cancel the import that the page shows. */
const handler: ActionHandler<"components.import.actions.cancel"> = async (
  ctx,
) => {
  const db = database(ctx.db);
  const ref = {
    workspaceId: ctx.workspaceId,
    addonId: ctx.addonId,
    importId: ctx.body.importId,
  };
  const status = await importStatus(db, ref);
  if (
    !status ||
    status === "completed" ||
    status === "cancelled" ||
    !(await moveImport(db, ref, [status], "cancelled"))
  )
    return { status: "nothing", message: "This import is not open." };
  return { status: "cancelled", message: CANCELLED[status] };
};
export default handler;
