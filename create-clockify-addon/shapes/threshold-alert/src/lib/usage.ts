import {
  entryMilliseconds,
  timeEntriesIn,
} from "@apet97/clockify-addon-sdk/define";
import {
  dayIn,
  localPeriod,
  type LocalPeriod,
} from "@apet97/clockify115-sdk/dates";
import type { Context } from "../generated/context.js";

const DAY_MS = 86_400_000;
/** How many months before this one still count time that somebody saves late. */
const LATE_MONTHS = 1;

/** The months that a check reads, oldest first. */
export function monthsAt(now: number, timeZone: string): LocalPeriod[] {
  const months: LocalPeriod[] = [];
  let day = dayIn(now, timeZone);
  while (months.length <= LATE_MONTHS) {
    const month = localPeriod(day, { timeZone, period: "month" });
    months.unshift(month);
    day = dayIn(Date.parse(month.from) - DAY_MS, "UTC");
  }
  return months;
}

/**
 * The working time of each project in each of the months, in milliseconds, by month and project ID. An entry counts in
 * the month in which it starts. One read covers all months.
 */
export async function usage(
  clockify: Context["jobs.check"]["clockify"],
  months: readonly LocalPeriod[],
): Promise<ReadonlyMap<string, number>> {
  const { start, timeZone } = months[0]!;
  const { end } = months.at(-1)!;
  const used = new Map<string, number>();
  for await (const entry of timeEntriesIn(
    clockify,
    { start, end },
    { types: ["REGULAR"] },
  )) {
    const month = dayIn(entry.timeInterval.start, timeZone).slice(0, 7);
    const key = `${month} ${entry.projectId}`;
    used.set(key, (used.get(key) ?? 0) + entryMilliseconds(entry));
  }
  return used;
}

/** The thresholds that a total has reached, in whole numbers, so that exactly 80 % counts. */
export const reached = (
  usedMs: number,
  limitMs: number,
  percents: readonly number[],
) => percents.filter((percent) => usedMs * 100 >= limitMs * percent);
