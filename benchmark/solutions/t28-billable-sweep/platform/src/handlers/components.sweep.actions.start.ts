import { randomUUID } from "node:crypto";
import { json, viewerCalendar } from "@apet97/clockify-addon-sdk/define";
import type { ActionHandler } from "../generated/handlers.js";
import { SWEEPS } from "../lib/sweeps.js";

const handler: ActionHandler<"components.sweep.actions.start"> = async (
  ctx,
) => {
  const { from, to, userIds } = ctx.body;
  const { timeZone } = await viewerCalendar(ctx.clockify, ctx.claims);
  const window = ctx.days(from, to, timeZone);
  const jobId = randomUUID();
  await ctx.storage.put(SWEEPS, jobId, { status: "running", changed: 0 });
  const started = await ctx.jobs.start("sweep", {
    subjectId: jobId,
    data: { ...window, userIds },
  });
  if (started.status !== "started") {
    await ctx.storage.put(SWEEPS, jobId, { status: "failed", changed: 0 });
    return json({ message: "The sweep could not start." }, 409);
  }
  return json({ jobId }, 202);
};
export default handler;
