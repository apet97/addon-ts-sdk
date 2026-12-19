import type { AddonJobContext } from "@apet97/clockify-addon-sdk/define";
import type { EngineRuntime } from "./engine.js";

/** The engine runtime of a job: its storage, the add-on's clock, the fence, progress and the SDK's row ledger. */
export function jobRuntime(
  ctx: Pick<
    AddonJobContext,
    | "storage"
    | "store"
    | "jobs"
    | "subjectId"
    | "fence"
    | "sleep"
    | "progress"
    | "processRow"
    | "releaseRow"
  >,
): EngineRuntime {
  return {
    storage: ctx.storage,
    jobs: ctx.jobs,
    now: () => ctx.store.now(),
    fence: async () => void (await ctx.fence()),
    sleep: (ms) => ctx.sleep(ms),
    progress: (report) => ctx.progress(report),
    processRow: (input) => ctx.processRow(input),
    releaseRow: (key) => ctx.releaseRow(key),
    getRow: (key) => ctx.store.getRow(ctx.subjectId, key),
  };
}
