import type { ActionHandler } from "../generated/handlers.js";
import { failureOf, readProjects, readUsers } from "../lib/clockify.js";
import { currentPlan } from "../lib/engine.js";
import { importSubject } from "../lib/rows.js";
import { planDigest } from "../lib/plan.js";
import {
  MigrationChanged,
  openMigration,
  saveMigration,
} from "../lib/store.js";

/**
 * Start or continue the import. The start is refused when the preview is not the one on the page of the admin, or when
 * anything the plan uses changed since (PLAN_STALE), and when the plan has blockers (MAPPING_BLOCKED). The first start
 * locks the mapping.
 */
const handler: ActionHandler<"components.migrate.actions.start"> = async (
  ctx,
) => {
  const item = await openMigration(ctx.storage);
  const migration = item?.value;
  if (!item || !migration?.preview || migration.status !== "previewed")
    return {
      status: "refused",
      code: "NO_PREVIEW",
      message: "Preview the import first.",
    };
  if (ctx.body.digest !== migration.preview.digest)
    return {
      status: "refused",
      code: "PLAN_STALE",
      message:
        "Nothing was imported. Someone made another preview after you opened this page. Open the page again to see it.",
    };
  const stale = {
    status: "refused",
    code: "PLAN_STALE",
    message:
      "Something the plan uses changed since the preview. Preview again.",
  } as const;
  try {
    const [users, projects] = await Promise.all([
      readUsers(ctx.clockify),
      readProjects(ctx.clockify),
    ]);
    if (
      planDigest(migration.snapshotHash, migration.mapping, users, projects) !==
      migration.preview.digest
    )
      return stale;
    const plan = await currentPlan(ctx, migration, users, projects);
    if (plan.blockers.length)
      return {
        status: "refused",
        code: "MAPPING_BLOCKED",
        message: plan.blockers.map((blocker) => blocker.message).join(" "),
      };
    await saveMigration(
      ctx.storage,
      {
        ...migration,
        status: "importing",
        locked: true,
        starts: (migration.starts ?? 0) + 1,
        // What an earlier run found says nothing about this one.
        ratesLeft: undefined,
        report: undefined,
        stop: undefined,
      },
      item.revision,
    );
  } catch (error) {
    if (error instanceof MigrationChanged) return stale;
    const failure = await failureOf(error);
    if (!failure) throw error;
    return { status: "failed", ...failure };
  }
  const subjectId = importSubject(migration);
  const started = await ctx.jobs.start("import", { subjectId });
  return started.status === "started"
    ? { status: "started", subjectId }
    : {
        status: "refused",
        code: "IMPORT_RUNNING",
        // The status is saved already, so jobs.resume starts it.
        message:
          "The import is saved. If it does not run yet, the add-on starts it by itself within an hour.",
      };
};
export default handler;
