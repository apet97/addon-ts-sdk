import type { JobHandler } from "../generated/handlers.js";

const handler: JobHandler<"jobs.act"> = async (ctx) => {
  for (;;) {
    // A person can move or cancel the plan while this waits.
    const plan = await ctx.storage.get<string>("plans", ctx.subjectId);
    if (!plan) return;
    const left = Date.parse(plan.value) - ctx.now();
    if (left <= 0) break;
    await ctx.sleep(Math.min(left, 30_000));
  }
  // Do the work here, in a way that a second run finds it done.
  await ctx.storage.put(
    "done",
    ctx.subjectId,
    new Date(ctx.now()).toISOString(),
  );
  await ctx.storage.delete("plans", ctx.subjectId);
};
export default handler;
