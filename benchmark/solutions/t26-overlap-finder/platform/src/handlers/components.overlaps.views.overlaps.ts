import { json, viewerCalendar } from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";
import { findOverlaps } from "../lib/overlaps.js";

const handler: ViewHandler<"components.overlaps.views.overlaps"> = async (
  ctx,
) => {
  const { timeZone } = await viewerCalendar(ctx.clockify, ctx.claims);
  const window = ctx.days(ctx.query.from, ctx.query.to, timeZone);
  const overlaps = await findOverlaps(ctx, window);
  return json({
    overlaps: overlaps.map(({ userId, first, second, minutes }) => ({
      userId,
      entryIds: [first.id, second.id],
      minutes,
    })),
  });
};
export default handler;
