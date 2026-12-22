import {
  entryHours,
  listAll,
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

const handler: ViewHandler<"components.under.views.underHours"> = async (
  ctx,
) => {
  const { weekStart } = ctx.query;
  const minimumHours = ctx.settings.minimumHours;
  const week = ctx.days(weekStart, lastDay(weekStart), "UTC");
  // Every user, so that a user with nothing logged in the week is in the answer.
  const everyone = await listAll(ctx.clockify.users.list, {
    status: "ALL",
    "include-roles": false,
  });
  const hours = new Map(everyone.map((user) => [user.id, 0]));
  for await (const entry of timeEntriesIn(ctx.clockify, week, {
    userIds: [...hours.keys()],
    types: ["REGULAR"],
  }))
    hours.set(entry.userId, (hours.get(entry.userId) ?? 0) + entryHours(entry));
  const users = [...hours]
    .filter(([, total]) => total < minimumHours)
    .sort(([a, x], [b, y]) => x - y || a.localeCompare(b))
    .map(([userId, total]) => ({
      userId,
      hours: round(total),
      missingHours: round(minimumHours - total),
    }));
  return { weekStart, minimumHours, users };
};
export default handler;
