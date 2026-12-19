import {
  entryHours,
  projectNames,
  round,
  timeEntriesIn,
} from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";

const handler: ViewHandler<"components.hours.views.hoursByProject"> = async (
  ctx,
) => {
  const { start, end } = ctx.query;
  const window = ctx.days(String(start), String(end), "UTC");
  const names = await projectNames(ctx.clockify);
  const hours = new Map<string | null, number>();
  for await (const entry of timeEntriesIn(ctx.clockify, window)) {
    const key = entry.projectId || null;
    hours.set(key, (hours.get(key) ?? 0) + entryHours(entry));
  }
  const projects = [...hours]
    .map(([projectId, total]) => ({
      projectId,
      projectName: projectId
        ? (names.get(projectId) ?? projectId)
        : "No project",
      hours: round(total, 2),
    }))
    .sort(
      (a, b) => b.hours - a.hours || a.projectName.localeCompare(b.projectName),
    );
  return { projects };
};
export default handler;
