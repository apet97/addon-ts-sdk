import {
  forEachRecord,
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
  LIMITS,
  limitsOf,
  SETTINGS,
  SIGNING_SECRET,
  type Limit,
  type Settings,
} from "../lib/config.js";
import { stored } from "../lib/stored.js";
import { monthsAt, reached, usage } from "../lib/usage.js";

/**
 * Compare the hours of each month with the limits and the thresholds that it had, raise one alert for each threshold that
 * is reached, and send the alerts that wait.
 */
const handler: JobHandler<"jobs.check"> = async (ctx) => {
  const { workspaceId } = ctx;
  const settings = await stored<Settings>(ctx.storage, SETTINGS);
  const limits = await stored<Limit>(ctx.storage, LIMITS);
  const current = settings.at(-1);
  if (!current || !limits.length) return;
  const raisedAt = ctx.now();
  const months = monthsAt(raisedAt, current.timeZone);
  const used = await usage(ctx.clockify, months);
  const names = await projectNames(ctx.clockify);
  const found: SqlStatement[] = [];
  for (const { from, end } of months) {
    const period = from.slice(0, 7);
    const inMonth = ({ savedAt }: { readonly savedAt: number }) =>
      savedAt < Date.parse(end);
    const percents = settings.filter(inMonth).at(-1)?.percents ?? [];
    for (const [projectId, hours] of limitsOf(limits.filter(inMonth))) {
      const projectName = names.get(projectId) ?? projectId;
      const usedMs = used.get(`${period} ${projectId}`) ?? 0;
      const limitMs = hoursToMilliseconds(hours);
      for (const percent of reached(usedMs, limitMs, percents))
        found.push(
          raise(workspaceId, {
            projectId,
            projectName,
            percent,
            period,
            usedMs,
            limitMs,
            raisedAt,
          }),
        );
    }
  }
  if (found.length) await ctx.fencedAtomic(found);

  const waiting = await alerts(database(ctx.db), workspaceId, {
    waiting: true,
  });
  await forEachRecord(waiting, async (alert) => {
    // An admin can save the settings while the job sends, so each message goes out with those that are saved now.
    const saved = await stored<Settings>(ctx.storage, SETTINGS);
    const destination = saved.at(-1)?.destination;
    const secret = await ctx.secrets.get(SIGNING_SECRET);
    const result =
      destination && secret
        ? await ctx.deliver("alerts", {
            ...alertMessage(alert, destination, secret),
            // Each save of the settings starts a message over that the address did not take.
            attempt: saved.length,
          })
        : ({ status: "unsent" } as const);
    await ctx.fencedAtomic([settle(workspaceId, alert.id, result)]);
  });
};
export default handler;
