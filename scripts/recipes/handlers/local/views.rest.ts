import {
  dayWindow,
  hoursToMilliseconds,
  json,
  timeEntriesIn,
  viewerCalendar,
  workedDays,
  workShifts,
} from "@apet97/clockify-addon-sdk/define";
import { dayIn } from "@apet97/clockify115-sdk/dates";
import type { ViewHandler } from "../generated/handlers.js";

/** A pause of up to 4 hours belongs to a shift. A longer one is rest. */
const LONGEST_PAUSE = 4;
const REST = hoursToMilliseconds(11);
/** Entries from this many days before the range, for a shift over midnight and the rest before the first shift. */
const DAYS_BEFORE = 2;

const handler: ViewHandler<"views.rest"> = async (ctx) => {
  const { from, to } = ctx.query;
  const { timeZone } = await viewerCalendar(ctx.clockify, ctx.claims);
  const first = new Date(Date.parse(from) - DAYS_BEFORE * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const entries = [];
  for await (const entry of timeEntriesIn(
    ctx.clockify,
    dayWindow(first, to, timeZone),
    { userId: ctx.userId, types: ["REGULAR"] },
  ))
    entries.push(entry);
  const shown = (day: string) => day >= from && day <= to;
  return json({
    days: [...workedDays(entries, timeZone)]
      .filter(([day]) => shown(day))
      .map(([day, worked]) => ({ day, seconds: worked / 1000 })),
    shortRests: workShifts(entries, { longestPause: LONGEST_PAUSE })
      .filter(({ start }) => shown(dayIn(start, timeZone)))
      .filter(({ restBefore = Infinity }) => restBefore < REST)
      .map(({ start, restBefore }) => ({ start, restBefore })),
  });
};
export default handler;
