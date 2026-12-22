import {
  entryHours,
  round,
  timeEntriesIn,
  viewerCalendar,
} from "@apet97/clockify-addon-sdk/define";
import { localPeriod } from "@apet97/clockify115-sdk/dates";
import type { ViewHandler } from "../generated/handlers.js";

const handler: ViewHandler<"components.week.views.weekTotal"> = async (ctx) => {
  // The viewer's own time zone and week start, as Clockify shows them their weeks.
  const { timeZone, weekStart } = await viewerCalendar(
    ctx.clockify,
    ctx.claims,
  );
  const week = localPeriod(ctx.query.date, {
    timeZone,
    period: "week",
    weekStart,
  });
  let hours = 0;
  for await (const entry of timeEntriesIn(ctx.clockify, week, {
    userId: ctx.userId,
    types: ["REGULAR"],
  }))
    hours += entryHours(entry);
  return { weekStart: week.from, hours: round(hours) };
};
export default handler;
