import {
  entryMilliseconds,
  json,
  timeEntriesIn,
  viewerCalendar,
} from "@apet97/clockify-addon-sdk/define";
import { dayIn, localPeriod } from "@apet97/clockify115-sdk/dates";
import type { ViewHandler } from "../generated/handlers.js";

const handler: ViewHandler<"views.total"> = async (ctx) => {
  // The viewer's own time zone and week start, as Clockify shows them their days.
  const { timeZone, weekStart } = await viewerCalendar(
    ctx.clockify,
    ctx.claims,
  );
  const day = ctx.request.query?.get("date") ?? dayIn(ctx.now(), timeZone);
  let week;
  try {
    week = localPeriod(day, { timeZone, period: "week", weekStart });
  } catch {
    return json({ message: "Send date as YYYY-MM-DD." }, 400);
  }
  let milliseconds = 0;
  for await (const entry of timeEntriesIn(ctx.clockify, week, {
    userId: ctx.userId,
    // Working time only: a break, a holiday and time off are entries too.
    types: ["REGULAR"],
  }))
    milliseconds += entryMilliseconds(entry);
  return json({
    from: week.from,
    through: week.through,
    seconds: milliseconds / 1000,
    // Show the zone beside the total.
    timeZone,
  });
};
export default handler;
