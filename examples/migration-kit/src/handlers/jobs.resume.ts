import type { JobHandler } from "../generated/handlers.js";
import { checkSubject, openMigration } from "../lib/store.js";

/** Every hour, start the import or the check again if a process stopped while it ran. */
const handler: JobHandler<"jobs.resume"> = async (ctx) => {
  const migration = (await openMigration(ctx.storage))?.value;
  const job =
    migration?.status === "importing"
      ? "import"
      : migration?.status === "reconciling"
        ? "reconcile"
        : undefined;
  if (!migration || !job) return { resumed: null };
  const started = await ctx.jobs.start(job, {
    subjectId: job === "import" ? migration.id : checkSubject(migration.id),
  });
  return { resumed: migration.id, job, status: started.status };
};
export default handler;
