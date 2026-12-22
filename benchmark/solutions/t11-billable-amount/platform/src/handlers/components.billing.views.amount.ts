import {
  billableAmount,
  json,
  round,
  timeEntriesIn,
  workspaceCurrency,
} from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";

const handler: ViewHandler<"components.billing.views.amount"> = async (ctx) => {
  const window = ctx.days(ctx.query.start, ctx.query.end, "UTC");
  let amount = 0;
  for await (const entry of timeEntriesIn(ctx.clockify, window, {
    types: ["REGULAR"],
  }))
    amount += billableAmount(entry);
  const currency = await workspaceCurrency(ctx.clockify);
  return json({ currency, amount: round(amount) });
};
export default handler;
