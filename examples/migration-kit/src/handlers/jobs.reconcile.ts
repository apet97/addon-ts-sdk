import { JobFenceError } from "@apet97/clockify-addon-sdk/jobs";
import type { JobHandler } from "../generated/handlers.js";
import {
  failureOf,
  readEntry,
  readProjects,
  readUsers,
} from "../lib/clockify.js";
import {
  currentPlan,
  FINAL_CHECK_SETTLE_MS,
  reconcile,
} from "../lib/engine.js";
import { jobRuntime } from "../lib/runtime.js";
import { checkSubject, openMigration, updateMigration } from "../lib/store.js";

const handler: JobHandler<"jobs.reconcile"> = async (ctx) => {
  const item = await openMigration(ctx.storage);
  const migration = item?.value;
  if (
    !migration ||
    checkSubject(migration.id) !== ctx.subjectId ||
    migration.status !== "reconciling"
  )
    return { status: "skipped" };
  const runtime = jobRuntime(ctx);
  const back = (change: object) =>
    updateMigration(ctx.storage, (current) =>
      current.id === migration.id && current.status === "reconciling"
        ? { ...current, ...change }
        : undefined,
    );
  try {
    while (
      runtime.now() - (migration.importedAt ?? 0) <
      FINAL_CHECK_SETTLE_MS
    ) {
      await runtime.fence();
      await runtime.sleep(250);
    }
    const [users, projects] = await Promise.all([
      readUsers(ctx.clockify),
      readProjects(ctx.clockify),
    ]);
    const plan = await currentPlan(ctx.storage, migration, users, projects);
    const report = await reconcile(runtime, migration, plan, (id) =>
      readEntry(ctx.clockify, id),
    );
    await back({
      status: report.status === "passed" ? "checked" : "imported",
      report,
    });
    return {
      status: report.status,
      expected: report.expected,
      actual: report.actual,
    };
  } catch (error) {
    if (error instanceof JobFenceError) throw error;
    const failure = await failureOf(error);
    await back({ status: "imported" });
    if (!failure) throw error;
    return { status: "failed", ...failure };
  }
};
export default handler;
