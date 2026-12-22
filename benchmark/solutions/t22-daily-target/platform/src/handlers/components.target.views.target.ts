import {
  entryHours,
  round,
  timeEntriesIn,
} from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";

const handler: ViewHandler<"components.target.views.target"> = async (ctx) => {
  const day = ctx.days(ctx.query.date, ctx.query.date, "UTC");
  const targetHours = ctx.settings.dailyTargetHours;
  let logged = 0;
  for await (const entry of timeEntriesIn(ctx.clockify, day, {
    userId: ctx.userId,
    types: ["REGULAR"],
  }))
    logged += entryHours(entry);
  return {
    targetHours,
    loggedHours: round(logged),
    remainingHours: round(Math.max(0, targetHours - logged)),
  };
};
export default handler;
