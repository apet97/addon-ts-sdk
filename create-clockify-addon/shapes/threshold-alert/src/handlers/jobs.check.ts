import {
  hoursToMilliseconds,
  projectNames,
} from "@apet97/clockify-addon-sdk/define";
import type { SqlStatement } from "@apet97/clockify-addon-sdk/stores/sql";
import type { JobHandler } from "../generated/handlers.js";
import {
  alertMessage,
  alerts,
  database,
  raise,
  settle,
} from "../lib/alerts.js";
import {
  CHECKED,
  configOf,
  lastCheck,
  LIMITS,
  SETTINGS,
  SIGNING_SECRET,
  type Checked,
  type Limit,
} from "../lib/config.js";
import { stored } from "../lib/stored.js";
import { monthsAt, reached, usage } from "../lib/usage.js";

/**
 * Compare the hours of this month with the limits, raise one alert for each threshold that is reached, and send the
 * alerts that wait. A month that has ended is compared again only when it has more time than at the last check, or when
 * an admin saved the limit or the settings after that check and before the month ended.
 */
const handler: JobHandler<"jobs.check"> = async (ctx) => {
  const { workspaceId } = ctx;
  const config = await configOf(ctx.storage);
  if (!config) return;
  const { timeZone, percents, destination } = config;
  const limits = await stored<Limit>(ctx.storage, LIMITS);
  if (limits.length) {
    const now = ctx.now();
    const last = await lastCheck(ctx.storage);
    const names = await projectNames(ctx.clockify);
    const used: Record<string, Record<string, number>> = {};
    const found: SqlStatement[] = [];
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
          found.push(
            raise(workspaceId, {
              projectId,
              projectName: names.get(projectId) ?? projectId,
              percent,
              period,
              usedMs,
              limitMs,
              raisedAt: now,
            }),
          );
      }
    }
    if (found.length) await ctx.fencedAtomic(found);
    // Last: a check that stops before this line compares the same time again.
    await ctx.fence();
    await ctx.storage.put(SETTINGS, CHECKED, {
      at: now,
      used,
    } satisfies Checked);
  }

  const secret = await ctx.secrets.get(SIGNING_SECRET);
  const waiting = await alerts(database(ctx.db), workspaceId, {
    waiting: true,
  });
  for (const alert of waiting) {
    const result =
      destination && secret
        ? await ctx.deliver("alerts", {
            ...alertMessage(alert, destination, secret),
            // Each save of the settings starts a message over that the address did not take.
            attempt: config.saves,
          })
        : ({ status: "unsent" } as const);
    await ctx.fencedAtomic([settle(workspaceId, alert.id, result)]);
  }
};
export default handler;
