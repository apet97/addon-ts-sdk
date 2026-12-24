import type { ActionHandler } from "../generated/handlers.js";
import { importSubject } from "../lib/rows.js";
import {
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
      {
        ...migration,
        status: "reconciling",
        // An earlier answer must not stand for this check, should it not finish.
        report: undefined,
        stop: undefined,
      },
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
  // The final check runs as the import job of the source account, so it can release a row whose entry is gone.
  const subjectId = importSubject(migration);
  const started = await ctx.jobs.start("import", { subjectId });
  return started.status === "started"
    ? { status: "started", subjectId }
    : {
        status: "refused",
        code: "CHECK_RUNNING",
        // The status is saved already, so jobs.resume starts it.
        message:
          "The final check is saved. If it does not run yet, the add-on starts it by itself within an hour.",
      };
};
export default handler;
