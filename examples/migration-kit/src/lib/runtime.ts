import { setTimeout as delay } from "node:timers/promises";
import type { WorkspaceData } from "@apet97/clockify-addon-sdk/define";
import type { EngineRuntime } from "./engine.js";

/** The engine runtime of a job: its storage, clock, fence and progress. */
export function jobRuntime(ctx: {
  readonly storage: WorkspaceData;
  readonly store: { now(): number };
  fence(): Promise<unknown>;
  progress(report: {
    done: number;
    total?: number;
    message?: string;
  }): Promise<unknown>;
}): EngineRuntime {
  return {
    storage: ctx.storage,
    now: () => ctx.store.now(),
    fence: async () => void (await ctx.fence()),
    sleep: (ms) => delay(ms),
    progress: async (report) => void (await ctx.progress(report)),
  };
}
