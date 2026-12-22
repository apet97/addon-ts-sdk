import type { LifecycleHandler } from "../generated/handlers.js";

const handler: LifecycleHandler<"lifecycle.installed"> = async (ctx) => {
  await ctx.jobs.start("fill");
};
export default handler;
