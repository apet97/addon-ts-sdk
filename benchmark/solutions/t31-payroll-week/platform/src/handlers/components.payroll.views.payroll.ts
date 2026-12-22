import {
  entryHours,
  round,
  timeEntriesIn,
} from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";

const DAY = 86_400_000;

/** The last of the 7 UTC days that start on `weekStart`. */
const lastDay = (weekStart: string) =>
  new Date(Date.parse(`${weekStart}T00:00:00Z`) + 6 * DAY)
    .toISOString()
    .slice(0, 10);

const handler: ViewHandler<"components.payroll.views.payroll"> = async (
  ctx,
) => {
  const { weekStart } = ctx.query;
  const week = ctx.days(weekStart, lastDay(weekStart), "UTC");
  const hours = new Map<string, number>();
  for await (const entry of timeEntriesIn(ctx.clockify, week, {
    types: ["REGULAR"],
  }))
    hours.set(entry.userId, (hours.get(entry.userId) ?? 0) + entryHours(entry));
  const users = [...hours]
    .map(([userId, total]) => ({ userId, hours: round(total) }))
    .sort((a, b) => a.userId.localeCompare(b.userId));
  return { weekStart, users };
};
export default handler;
