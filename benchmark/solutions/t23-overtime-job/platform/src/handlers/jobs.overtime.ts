import {
  entryHours,
  round,
  timeEntriesIn,
} from "@apet97/clockify-addon-sdk/define";
import type { JobHandler } from "../generated/handlers.js";
import { RESULTS, type Overtime } from "../lib/overtime.js";

const handler: JobHandler<"jobs.overtime"> = async (ctx) => {
  const { weekStart, start, end } = ctx.data as {
    weekStart: string;
    start: string;
    end: string;
  };
  // The limit as it is saved when the run starts.
  const limit = ctx.settings.weeklyLimitHours;
  const hours = new Map<string, number>();
  for await (const entry of timeEntriesIn(
    ctx.clockify,
    { start, end },
    { types: ["REGULAR"] },
  ))
    hours.set(entry.userId, (hours.get(entry.userId) ?? 0) + entryHours(entry));
  const users = [...hours]
    .filter(([, total]) => total > limit)
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .map(([userId, total]) => ({
      userId,
      hours: round(total),
      overtimeHours: round(total - limit),
    }));
  const result: Overtime = { weekStart, users };
  await ctx.fence();
  await ctx.storage.put(RESULTS, weekStart, result);
  return { users: users.length };
};
export default handler;
