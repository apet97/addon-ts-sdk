import type { ActionHandler } from "../generated/handlers.js";
import {
  checkSubject,
  MigrationChanged,
  openMigration,
  saveMigration,
} from "../lib/store.js";

/** Start the final check, which compares every written row with the source. */
const handler: ActionHandler<"actions.reconcile"> = async (ctx) => {
  const item = await openMigration(ctx.storage);
  const migration = item?.value;
  if (
    !item ||
    (migration?.status !== "imported" && migration?.status !== "checked")
  )
    return {
      status: "refused",
      code: "NOT_IMPORTED",
      message: "Run the import first.",
    };
  try {
    await saveMigration(
      ctx.storage,
      { ...migration, status: "reconciling" },
      item.revision,
    );
  } catch (error) {
    if (!(error instanceof MigrationChanged)) throw error;
    return {
      status: "refused",
      code: "MIGRATION_CHANGED",
      message: "Open the page again.",
    };
  }
  const started = await ctx.jobs.start("reconcile", {
    subjectId: checkSubject(migration.id),
  });
  return started.status === "started"
    ? { status: "started", subjectId: checkSubject(migration.id) }
    : {
        status: "refused",
        code: "CHECK_RUNNING",
        message: `The check did not start: ${started.reason}.`,
      };
};
export default handler;
