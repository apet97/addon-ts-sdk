import {
  entryMilliseconds,
  timeEntriesIn,
  type TimeWindow,
} from "@apet97/clockify-addon-sdk/define";
import type { Context } from "../generated/context.js";

/** The working time of each project in a window, in milliseconds, by project ID. */
export async function usage(
  clockify: Context["jobs.check"]["clockify"],
  window: TimeWindow,
): Promise<ReadonlyMap<string, number>> {
  const used = new Map<string, number>();
  for await (const entry of timeEntriesIn(clockify, window, {
    types: ["REGULAR"],
  }))
    if (entry.projectId)
      used.set(
        entry.projectId,
        (used.get(entry.projectId) ?? 0) + entryMilliseconds(entry),
      );
  return used;
}

/** The thresholds that a total has reached, in whole numbers, so that exactly 80 % counts. */
export const reached = (
  usedMs: number,
  limitMs: number,
  percents: readonly number[],
) => percents.filter((percent) => usedMs * 100 >= limitMs * percent);
