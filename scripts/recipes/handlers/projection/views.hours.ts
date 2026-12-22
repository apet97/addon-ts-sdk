import { json } from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";
import { projections } from "../generated/projections.js";

const WEEK_MS = 7 * 86_400_000;

const handler: ViewHandler<"views.hours"> = async (ctx) => {
  const hours: Record<string, number> = {};
  const rows = await projections.entries.rows(ctx, {
    startedFrom: ctx.now() - WEEK_MS,
  });
  for (const { projectId, startedAt, endedAt } of rows) {
    if (!projectId || endedAt === null) continue;
    hours[projectId] =
      (hours[projectId] ?? 0) + (endedAt - startedAt) / 3_600_000;
  }
  return json(hours);
};
export default handler;
