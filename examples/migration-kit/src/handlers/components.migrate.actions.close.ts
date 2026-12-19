import type { ActionHandler } from "../generated/handlers.js";
import { formBody } from "../lib/form.js";
import { closeMigration, openMigration } from "../lib/store.js";

/** Close the open migration. What was written to Clockify stays, and so do the receipts, until uninstall. */
const handler: ActionHandler<"components.migrate.actions.close"> = async (
  ctx,
) => {
  const body = formBody(ctx.body);
  const item = await openMigration(ctx.storage);
  if (!item) return { status: "nothing", message: "No migration is open." };
  if (item.value.status === "importing" || item.value.status === "reconciling")
    return {
      status: "refused",
      code: "IMPORT_RUNNING",
      message: "The import or the check is running. Wait until it ends.",
    };
  const reason =
    typeof body.reason === "string" && body.reason.trim()
      ? body.reason.trim().slice(0, 500)
      : item.value.status === "checked"
        ? "COMPLETE"
        : "PARTIAL";
  if (!(await closeMigration(ctx.storage, item, reason)))
    return {
      status: "refused",
      code: "MIGRATION_CHANGED",
      message: "Open the page again.",
    };
  return { status: "closed", migrationId: item.value.id, reason };
};
export default handler;
