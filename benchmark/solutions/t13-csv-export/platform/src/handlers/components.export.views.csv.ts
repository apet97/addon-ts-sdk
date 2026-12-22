import {
  csv,
  entryHours,
  projectNames,
  timeEntriesIn,
  userNames,
} from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";

const handler: ViewHandler<"components.export.views.csv"> = async (ctx) => {
  const window = ctx.days(ctx.query.start, ctx.query.end, "UTC");
  const [users, projects] = await Promise.all([
    userNames(ctx.clockify),
    projectNames(ctx.clockify),
  ]);
  const rows: { start: string; cells: string[] }[] = [];
  for await (const entry of timeEntriesIn(ctx.clockify, window, {
    types: "all",
  })) {
    const start = new Date(entry.timeInterval.start).toISOString();
    rows.push({
      start,
      cells: [
        start.slice(0, 10),
        users.get(entry.userId) ?? "",
        projects.get(entry.projectId ?? "") ?? "",
        entry.description ?? "",
        entryHours(entry).toFixed(2),
      ],
    });
  }
  // UTC ISO instants sort as text.
  rows.sort((a, b) => (a.start < b.start ? -1 : 1));
  return csv(
    ["date", "user", "project", "description", "hours"],
    rows.map(({ cells }) => cells),
  );
};
export default handler;
