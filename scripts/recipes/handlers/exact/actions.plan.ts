import type { ActionHandler } from "../generated/handlers.js";

const handler: ActionHandler<"actions.plan"> = async (ctx) => {
  const { id, at } = ctx.body;
  await ctx.storage.put("plans", id, at);
  // jobs.watch may look only after this time.
  if (Date.parse(at) - ctx.now() < 10 * 60_000)
    await ctx.jobs.start("act", { subjectId: id });
  return { planned: true };
};
export default handler;
