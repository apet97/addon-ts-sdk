import { JobFenceError } from "@apet97/clockify-addon-sdk/jobs";
import type { JobHandler } from "../generated/handlers.js";
import {
  clockifyDestination,
  failureOf,
  readProjects,
  readUsers,
} from "../lib/clockify.js";
import { currentPlan, runImport } from "../lib/engine.js";
import { jobRuntime } from "../lib/runtime.js";
import { openMigration, updateMigration } from "../lib/store.js";

const handler: JobHandler<"jobs.import"> = async (ctx) => {
  const item = await openMigration(ctx.storage);
  const migration = item?.value;
  if (migration?.id !== ctx.subjectId || migration.status !== "importing")
    return { status: "skipped" };
  const finish = (change: {
    status: "imported" | "stopped";
    stop?: { code: string; message: string };
  }) =>
    updateMigration(ctx.storage, (current) =>
      current.id === migration.id && current.status === "importing"
        ? {
            ...current,
            ...change,
            ...(change.status === "imported" && {
              importedAt: ctx.store.now(),
              stop: undefined,
            }),
          }
        : undefined,
    );
  try {
    const [users, projects] = await Promise.all([
      readUsers(ctx.clockify),
      readProjects(ctx.clockify),
    ]);
    const plan = await currentPlan(ctx.storage, migration, users, projects);
    const result = await runImport(
      jobRuntime(ctx),
      clockifyDestination(ctx.clockify),
      migration,
      plan,
    );
    if (result.status === "imported") await finish({ status: "imported" });
    else
      await finish({
        status: "stopped",
        stop: { code: result.code, message: result.message },
      });
    return result;
  } catch (error) {
    if (error instanceof JobFenceError) throw error;
    const failure = await failureOf(error);
    await finish({
      status: "stopped",
      stop: failure ?? {
        code: "ADDON_ERROR",
        message: "The import stopped because of an error in the add-on.",
      },
    });
    if (!failure) throw error;
    return { status: "stopped", ...failure };
  }
};
export default handler;
