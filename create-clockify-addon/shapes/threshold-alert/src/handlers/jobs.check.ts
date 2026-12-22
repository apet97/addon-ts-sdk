import {
  hoursToMilliseconds,
  projectNames,
} from "@apet97/clockify-addon-sdk/define";
import { dayIn, localPeriod } from "@apet97/clockify115-sdk/dates";
import type { JobHandler } from "../generated/handlers.js";
import { alerts, database, raise } from "../lib/alerts.js";
import { configOf, LIMITS, type Limit } from "../lib/config.js";
import { deliverAlerts } from "../lib/jobs.js";
import { stored } from "../lib/stored.js";
import { reached, usage } from "../lib/usage.js";

/** Compare the hours of this month with the limits, and raise one alert for each threshold that is reached. */
const handler: JobHandler<"jobs.check"> = async (ctx) => {
  const config = await configOf(ctx.storage);
  const limits = await stored<Limit>(ctx.storage, LIMITS);
  let raised = 0;
  if (config && limits.length) {
    const now = ctx.now();
    const { timeZone, percents, destination } = config;
    const month = localPeriod(dayIn(now, timeZone), {
      timeZone,
      period: "month",
    });
    const used = await usage(ctx.clockify, month);
    const names = await projectNames(ctx.clockify);
    const found = limits.flatMap(({ projectId, hours }) => {
      const usedMs = used.get(projectId) ?? 0;
      const limitMs = hoursToMilliseconds(hours);
      return reached(usedMs, limitMs, percents).map((percent) =>
        raise(ctx.workspaceId, {
          id: crypto.randomUUID(),
          projectId,
          projectName: names.get(projectId) ?? projectId,
          percent,
          period: month.from.slice(0, 7),
          usedMs,
          limitMs,
          raisedAt: now,
          delivery: destination ? "pending" : "unsent",
        }),
      );
    });
    if (found.length) raised = (await ctx.fencedAtomic(found)).flat().length;
  }
  const waiting = await alerts(database(ctx.db), ctx.workspaceId, {
    pending: true,
    limit: 1,
  });
  if (waiting.length) await deliverAlerts(ctx.jobs);
  return { raised };
};
export default handler;
