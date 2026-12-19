import { HttpError } from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";
import { SWEEPS, type Sweep } from "../lib/sweeps.js";

const handler: ViewHandler<"components.sweep.views.progress"> = async (ctx) => {
  const item = await ctx.storage.get<Sweep>(SWEEPS, ctx.params.jobId);
  if (!item) throw new HttpError(404, "No such sweep.");
  return item.value;
};
export default handler;
