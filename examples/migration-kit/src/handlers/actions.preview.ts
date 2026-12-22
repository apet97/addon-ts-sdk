import type { ActionHandler } from "../generated/handlers.js";
import { failureOf, readProjects, readUsers } from "../lib/clockify.js";
import { currentPlan } from "../lib/engine.js";
import { planDigest, rows } from "../lib/plan.js";
import {
  MigrationChanged,
  openMigration,
  saveMigration,
} from "../lib/store.js";

/** The most rows the page names. */
const MAX_LEFT_OUT_KEPT = 200;

/** Preview the import: read Clockify, write nothing, and store the digest a start must match. */
const handler: ActionHandler<"actions.preview"> = async (ctx) => {
  const item = await openMigration(ctx.storage);
  if (!item)
    return {
      status: "refused",
      code: "NO_MIGRATION",
      message: "Read a source first.",
    };
  const migration = item.value;
  if (migration.status === "importing" || migration.status === "reconciling")
    return {
      status: "refused",
      code: "IMPORT_RUNNING",
      message: "The import or the check is running. Wait until it ends.",
    };
  try {
    const [users, projects] = await Promise.all([
      readUsers(ctx.clockify),
      readProjects(ctx.clockify),
    ]);
    const plan = await currentPlan(ctx, migration, users, projects);
    const preview = {
      digest: planDigest(
        migration.snapshotHash,
        migration.mapping,
        users,
        projects,
      ),
      at: ctx.now(),
      write: rows(plan).length,
      writtenEarlier: plan.writtenEarlier,
      changedSinceImport: plan.changedSinceImport,
      skipped: plan.skipped.length,
      // The same row twice in a file has one ID, and the page names an ID once.
      leftOut: [
        ...new Map(
          plan.skipped
            .filter(({ reason }) => reason !== "WRITTEN_EARLIER")
            .map((row) => [row.id, row]),
        ).values(),
      ].slice(0, MAX_LEFT_OUT_KEPT),
      blockers: plan.blockers,
      createProjects: [...plan.createProjects.values()],
      rateStreams: plan.streams.length,
    };
    await saveMigration(
      ctx.storage,
      { ...migration, status: "previewed", preview },
      item.revision,
    );
    return { status: "previewed", ...preview };
  } catch (error) {
    if (error instanceof MigrationChanged)
      return {
        status: "refused",
        code: "MIGRATION_CHANGED",
        message: "Someone else changed the migration. Preview again.",
      };
    const failure = await failureOf(error);
    if (!failure) throw error;
    return { status: "failed", ...failure };
  }
};
export default handler;
