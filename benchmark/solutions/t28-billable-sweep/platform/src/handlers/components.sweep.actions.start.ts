import { randomUUID } from "node:crypto";
import { json } from "@apet97/clockify-addon-sdk/define";
import type { ActionHandler } from "../generated/handlers.js";
import { DAY, dayRange } from "../lib/days.js";
import { isAdmin, SWEEPS } from "../lib/sweeps.js";

const handler: ActionHandler<"components.sweep.actions.start"> = async (
  ctx,
) => {
  if (!isAdmin(ctx.claims))
    return json({ message: "Only owners and admins may run a sweep." }, 403);
  const body = (ctx.body ?? {}) as {
    from?: unknown;
    to?: unknown;
    userIds?: unknown;
  };
  const { from, to, userIds } = body;
  if (
    typeof from !== "string" ||
    typeof to !== "string" ||
    !DAY.test(from) ||
    !DAY.test(to) ||
    from > to ||
    !Array.isArray(userIds) ||
    !userIds.every((id) => typeof id === "string")
  )
    return json({ message: "Send from, to (YYYY-MM-DD) and userIds." }, 400);
  const [lower, upper] = dayRange(
    from,
    to,
    String(ctx.claims.timezone ?? "UTC"),
  );
  const jobId = randomUUID();
  await ctx.storage.put(SWEEPS, jobId, { status: "running", changed: 0 });
  const started = await ctx.jobs.start("sweep", {
    subjectId: jobId,
    data: { from: lower, until: upper, userIds },
  });
  if (started.status !== "started") {
    await ctx.storage.put(SWEEPS, jobId, { status: "failed", changed: 0 });
    return json({ message: "The sweep could not start." }, 409);
  }
  return json({ jobId }, 202);
};
export default handler;
