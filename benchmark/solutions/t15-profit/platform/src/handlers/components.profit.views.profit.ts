import {
  billableAmount,
  entryHours,
  round,
  timeEntriesIn,
  workspaceCurrency,
} from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";

const handler: ViewHandler<"components.profit.views.profit"> = async (ctx) => {
  const window = ctx.days(ctx.query.start, ctx.query.end, "UTC");
  let revenue = 0;
  let cost = 0;
  for await (const entry of timeEntriesIn(ctx.clockify, window, {
    types: ["REGULAR"],
  })) {
    revenue += billableAmount(entry);
    // Clockify gives a rate in minor units: 4000 is 40.00 an hour.
    cost += ((entry.costRate?.amount ?? 0) * entryHours(entry)) / 100;
  }
  return {
    currency: await workspaceCurrency(ctx.clockify),
    revenue: round(revenue),
    cost: round(cost),
    profit: round(revenue - cost),
  };
};
export default handler;
