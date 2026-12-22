import { entryHours, round } from "@apet97/clockify-addon-sdk/define";
import { entriesStartingIn, localPeriod } from "@apet97/clockify115-sdk/dates";
import type { ViewHandler } from "../generated/handlers.js";

const handler: ViewHandler<"components.week.views.weekTotal"> = async (ctx) => {
  // The viewer's own time zone and week start, as Clockify shows them their weeks.
  const { settings } = await ctx.clockify.users.getCurrentUser();
  if (!settings) throw new Error("Clockify returned no user settings.");
  const week = localPeriod(ctx.query.date, {
    timeZone: settings.timeZone,
    period: "week",
    weekStart: settings.weekStart,
  });
  let hours = 0;
  // entriesStartingIn also yields a running timer, which entryHours counts as 0.
  for await (const entry of entriesStartingIn(
    ctx.clockify.timeEntries,
    ctx.userId,
    week,
  ))
    hours += entryHours(entry);
  return { weekStart: week.from, hours: round(hours) };
};
export default handler;
