import {
  hoursToMilliseconds,
  projectNames,
} from "@apet97/clockify-addon-sdk/define";
import type { JobHandler } from "../generated/handlers.js";
import { alerts, database, raise, type Alert } from "../lib/alerts.js";
import {
  CHECKED,
  configOf,
  lastCheck,
  LIMITS,
  SETTINGS,
  type Checked,
  type Limit,
} from "../lib/config.js";
import { deliverAlerts } from "../lib/jobs.js";
import { stored } from "../lib/stored.js";
import { monthsAt, reached, usage } from "../lib/usage.js";

/**
 * Compare the hours of this month with the limits, and raise one alert for each threshold that is reached. A month that
 * has ended is compared again only when it has more time than at the last check, or when an admin saved the limit or
 * the settings after that check and before the month ended.
 */
const handler: JobHandler<"jobs.check"> = async (ctx) => {
  const config = await configOf(ctx.storage);
  const limits = await stored<Limit>(ctx.storage, LIMITS);
  let raised = 0;
  if (config && limits.length) {
    const now = ctx.now();
    const { timeZone, percents, destination } = config;
    const last = await lastCheck(ctx.storage);
    const names = await projectNames(ctx.clockify);
    const used: Record<string, Record<string, number>> = {};
    const found: Alert[] = [];
    for (const month of monthsAt(now, timeZone)) {
      const period = month.from.slice(0, 7);
      const end = Date.parse(month.end);
      const total = await usage(ctx.clockify, month);
      const seen = (used[period] = {} as Record<string, number>);
      for (const { projectId, hours, savedAt } of limits) {
        const usedMs = total.get(projectId) ?? 0;
        seen[projectId] = usedMs;
        const before = last?.used[period]?.[projectId];
        const moreTime = before !== undefined && usedMs > before;
        const savedSince = [savedAt, config.savedAt].some(
          (at) => at < end && at > (last?.at ?? 0),
        );
        if (now >= end && !moreTime && !savedSince) continue;
        const limitMs = hoursToMilliseconds(hours);
        for (const percent of reached(usedMs, limitMs, percents))
          found.push({
            id: crypto.randomUUID(),
            projectId,
            projectName: names.get(projectId) ?? projectId,
            percent,
            period,
            usedMs,
            limitMs,
            raisedAt: now,
            delivery: destination ? "pending" : "unsent",
          });
      }
    }
    if (found.length)
      raised = (
        await ctx.fencedAtomic(
          found.map((alert) => raise(ctx.workspaceId, alert)),
        )
      ).flat().length;
    // Last: a check that stops before this line compares the same time again.
    await ctx.fence();
    await ctx.storage.put(SETTINGS, CHECKED, {
      at: now,
      used,
    } satisfies Checked);
  }
  const waiting = await alerts(database(ctx.db), ctx.workspaceId, {
    pending: true,
    limit: 1,
  });
  if (waiting.length) await deliverAlerts(ctx.jobs);
  return { raised };
};
export default handler;
