import { json } from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";
import { isAdmin, SWEEPS, type Sweep } from "../lib/sweeps.js";

const handler: ViewHandler<"components.sweep.views.progress"> = async (ctx) => {
  if (!isAdmin(ctx.claims))
    return json({ message: "Only owners and admins may check a sweep." }, 403);
  const jobId = ctx.request.query?.get("jobId");
  const item = jobId ? await ctx.storage.get<Sweep>(SWEEPS, jobId) : undefined;
  if (!item) return json({ message: "No such sweep." }, 404);
  return json(item.value);
};
export default handler;
