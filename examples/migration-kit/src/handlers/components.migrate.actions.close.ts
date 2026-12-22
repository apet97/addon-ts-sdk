import type { ActionHandler } from "../generated/handlers.js";
import { closeMigration, openMigration } from "../lib/store.js";

/** Close the migration that the page shows. What was written to Clockify stays, and so do the receipts, until uninstall. */
const handler: ActionHandler<"components.migrate.actions.close"> = async (
  ctx,
) => {
  const item = await openMigration(ctx.storage);
  if (!item) return { status: "nothing", message: "No migration is open." };
  const changed = {
    status: "refused",
    code: "MIGRATION_CHANGED",
    message:
      "Someone changed the migration after you opened this page. Open the page again.",
  } as const;
  if (item.value.id !== ctx.body.migrationId) return changed;
  if (item.value.status === "importing" || item.value.status === "reconciling")
    return {
      status: "refused",
      code: "IMPORT_RUNNING",
      message: "The import or the check is running. Wait until it ends.",
    };
  const reason = item.value.status === "checked" ? "COMPLETE" : "PARTIAL";
  if (!(await closeMigration(ctx.storage, item, reason))) return changed;
  return { status: "closed", migrationId: item.value.id, reason };
};
export default handler;
