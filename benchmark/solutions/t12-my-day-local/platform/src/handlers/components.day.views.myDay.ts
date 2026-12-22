import {
  entryMilliseconds,
  timeEntriesIn,
  viewerCalendar,
} from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";

const handler: ViewHandler<"components.day.views.myDay"> = async (ctx) => {
  const { date } = ctx.query;
  // The token of a workspace owner names no time zone. The profile then does.
  const { timeZone } = await viewerCalendar(ctx.clockify, ctx.claims);
  const day = ctx.days(date, date, timeZone);
  let milliseconds = 0;
  let entries = 0;
  for await (const entry of timeEntriesIn(ctx.clockify, day, {
    userId: ctx.userId,
    types: ["REGULAR"],
  })) {
    milliseconds += entryMilliseconds(entry);
    entries++;
  }
  return { date, seconds: milliseconds / 1000, entries };
};
export default handler;
