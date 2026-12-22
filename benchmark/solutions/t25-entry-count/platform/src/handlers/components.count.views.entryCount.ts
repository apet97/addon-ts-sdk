import { timeEntriesIn } from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";

const handler: ViewHandler<"components.count.views.entryCount"> = async (
  ctx,
) => {
  const window = ctx.days(ctx.query.start, ctx.query.end, "UTC");
  // timeEntriesIn reads every page of every user or throws, and the SDK sends a read answered 429 again.
  const entries = timeEntriesIn(ctx.clockify, window, { types: "all" });
  let count = 0;
  while (!(await entries.next()).done) count++;
  return { count };
};
export default handler;
