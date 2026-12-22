import { HttpError } from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";
import { RESULTS, type Overtime } from "../lib/overtime.js";

const handler: ViewHandler<"components.overtime.views.result"> = async (
  ctx,
) => {
  const result = await ctx.storage.get<Overtime>(RESULTS, ctx.query.weekStart);
  if (!result) throw new HttpError(404, "No run for this week has finished.");
  return result.value;
};
export default handler;
