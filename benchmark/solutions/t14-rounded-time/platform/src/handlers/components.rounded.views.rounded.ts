import {
  entryMilliseconds,
  timeEntriesIn,
} from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";

const MINUTE = 60_000;
const STEP_MINUTES = 15;

const handler: ViewHandler<"components.rounded.views.rounded"> = async (
  ctx,
) => {
  const window = ctx.days(ctx.query.start, ctx.query.end, "UTC");
  const found = [];
  for await (const entry of timeEntriesIn(ctx.clockify, window, {
    userId: ctx.userId,
    types: ["REGULAR"],
  }))
    found.push(entry);
  found.sort(
    (a, b) =>
      Date.parse(a.timeInterval.start) - Date.parse(b.timeInterval.start) ||
      a.id.localeCompare(b.id),
  );
  const entries = found.map((entry) => {
    const milliseconds = entryMilliseconds(entry);
    return {
      id: entry.id,
      minutes: milliseconds / MINUTE,
      // Whole steps of the exact length, so 30 minutes stays 30 and one second more becomes 45.
      roundedMinutes:
        Math.ceil(milliseconds / (STEP_MINUTES * MINUTE)) * STEP_MINUTES,
    };
  });
  return {
    entries,
    totalRoundedMinutes: entries.reduce(
      (total, { roundedMinutes }) => total + roundedMinutes,
      0,
    ),
  };
};
export default handler;
