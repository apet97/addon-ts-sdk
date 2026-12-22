import type { ActionHandler } from "../generated/handlers.js";
import { failureOf, readProjects, readUsers } from "../lib/clockify.js";
import { currentPlan } from "../lib/engine.js";
import { importSubject } from "../lib/rows.js";
import { planDigest, preImportRates } from "../lib/plan.js";
import {
  MigrationChanged,
  openMigration,
  saveMigration,
} from "../lib/store.js";

/**
 * Start or continue the import. The start is refused when the preview is not the one on the page of the admin, or when
 * anything the plan uses changed since (PLAN_STALE), and when the plan has blockers (MAPPING_BLOCKED). The first start
 * locks the mapping and records the project member rates the import restores at the end.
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
        preRates: migration.preRates ?? preImportRates(plan, projects),
        starts: (migration.starts ?? 0) + 1,
        // An earlier check says nothing about what this import writes.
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
        message: `The import did not start: ${started.reason}.`,
      };
};
export default handler;
