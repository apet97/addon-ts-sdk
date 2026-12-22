import {
  entryMilliseconds,
  timeEntriesIn,
  type TimeWindow,
} from "@apet97/clockify-addon-sdk/define";
import { dayIn, localPeriod } from "@apet97/clockify115-sdk/dates";
import type { Context } from "../generated/context.js";

const DAY_MS = 86_400_000;
/** How long after its end a month still counts time that somebody saves late. At most 28 days. */
export const LATE_DAYS = 7;

/** The months that a check reads: the one that runs and, in its first days, the one before. */
export function monthsAt(now: number, timeZone: string) {
  const today = dayIn(now, timeZone);
  const late = new Date(Date.parse(today) - LATE_DAYS * DAY_MS);
  const monthOf = (day: string) =>
    localPeriod(day, { timeZone, period: "month" });
  const month = monthOf(today);
  const before = monthOf(late.toISOString().slice(0, 10));
  return before.from === month.from ? [month] : [before, month];
}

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
