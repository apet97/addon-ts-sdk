import { JobFenceError } from "@apet97/clockify-addon-sdk/jobs";
import type { JobHandler } from "../generated/handlers.js";
import {
  clockifyDestination,
  failureOf,
  readEntry,
  readProjects,
  readUsers,
} from "../lib/clockify.js";
import {
  currentPlan,
  FINAL_CHECK_SETTLE_MS,
  reconcile,
  runImport,
} from "../lib/engine.js";
import { importSubject } from "../lib/rows.js";
import { jobRuntime } from "../lib/runtime.js";
import {
  openMigration,
  updateMigration,
  type Migration,
} from "../lib/store.js";

/**
 * The job of one source account: it runs the import while the open migration is importing, and the final check while
 * it is reconciling. Both use the account's rows, so the check can release a row whose entry Clockify lost.
 */
const handler: JobHandler<"jobs.import"> = async (ctx) => {
  const item = await openMigration(ctx.storage);
  const migration = item?.value;
  if (!migration || importSubject(migration) !== ctx.subjectId)
    return { status: "skipped" };
  const phase = migration.status;
  if (phase !== "importing" && phase !== "reconciling")
    return { status: "skipped" };
  const runtime = jobRuntime(ctx);
  const update = (change: Partial<Migration>) =>
    updateMigration(ctx.storage, (current) =>
      current.id === migration.id && current.status === phase
        ? { ...current, ...change }
        : undefined,
    );
  try {
    if (phase === "reconciling")
      await ctx.sleep(
        Math.max(
          0,
          (migration.importedAt ?? 0) + FINAL_CHECK_SETTLE_MS - ctx.store.now(),
        ),
      );
    const [users, projects] = await Promise.all([
      readUsers(ctx.clockify),
      readProjects(ctx.clockify),
    ]);
    const plan = await currentPlan(
      ctx,
      migration,
      users,
      projects,
      phase === "reconciling",
    );
    if (phase === "reconciling") {
      const report = await reconcile(runtime, migration, plan, (id) =>
        readEntry(ctx.clockify, id),
      );
      await update({
        status: report.status === "passed" ? "checked" : "imported",
        report,
      });
      return {
        status: report.status,
        expected: report.expected,
        actual: report.actual,
      };
    }
    const result = await runImport(
      runtime,
      clockifyDestination(ctx.clockify),
      migration,
      plan,
    );
    await update(
      result.status === "imported"
        ? { status: "imported", importedAt: ctx.store.now(), stop: undefined }
        : {
            status: "stopped",
            stop: { code: result.code, message: result.message },
          },
    );
    return result;
  } catch (error) {
    if (error instanceof JobFenceError) throw error;
    const failure = await failureOf(error);
    await update(
      phase === "reconciling"
        ? {
            status: "imported",
            stop: failure ?? {
              code: "ADDON_ERROR",
              message:
                "The final check stopped because of an error in the add-on.",
            },
          }
        : {
            status: "stopped",
            stop: failure ?? {
              code: "ADDON_ERROR",
              message: "The import stopped because of an error in the add-on.",
            },
          },
    );
    if (!failure) throw error;
    return {
      status: phase === "reconciling" ? "failed" : "stopped",
      ...failure,
    };
  }
};
export default handler;
