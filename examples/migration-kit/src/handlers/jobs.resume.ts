import type { JobHandler } from "../generated/handlers.js";
import { importSubject } from "../lib/rows.js";
import { openMigration } from "../lib/store.js";

/** Every hour, start the import or the check again if a process stopped while it ran. */
const handler: JobHandler<"jobs.resume"> = async (ctx) => {
  const migration = (await openMigration(ctx.storage))?.value;
  if (migration?.status !== "importing" && migration?.status !== "reconciling")
    return { resumed: null };
  const started = await ctx.jobs.start("import", {
    subjectId: importSubject(migration),
  });
  return {
    resumed: migration.id,
    job: migration.status === "importing" ? "import" : "reconcile",
    status: started.status,
  };
};
export default handler;
