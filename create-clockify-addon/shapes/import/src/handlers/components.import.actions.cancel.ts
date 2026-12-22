import type { ActionHandler } from "../generated/handlers.js";
import { database, moveImport, newest } from "../lib/imports.js";

const CANCELLED = {
  previewed: "The preview is cancelled.",
  importing: "The import stops after the rows in progress.",
  failed: "The import is cancelled.",
} as const;

const handler: ActionHandler<"components.import.actions.cancel"> = async (
  ctx,
) => {
  const db = database(ctx.db);
  const installation = { workspaceId: ctx.workspaceId, addonId: ctx.addonId };
  const open = (
    await newest(db, installation, 1, ["previewed", "importing", "failed"])
  ).at(0);
  if (
    !open ||
    !(await moveImport(
      db,
      { ...installation, importId: open.importId },
      [open.status],
      "cancelled",
    ))
  )
    return { status: "nothing", message: "No import is open." };
  return { status: "cancelled", message: CANCELLED[open.status] };
};
export default handler;
