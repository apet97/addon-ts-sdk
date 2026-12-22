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
  const rows: string[][] = [];
  for await (const entry of timeEntriesIn(ctx.clockify, window, {
    types: "all",
  }))
    rows.push([
      new Date(entry.timeInterval.start).toISOString(),
      users.get(entry.userId) ?? "",
      projects.get(entry.projectId ?? "") ?? "",
      entry.description ?? "",
      entryHours(entry).toFixed(2),
    ]);
  // UTC ISO instants sort as text; the first column then keeps only the date.
  rows.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  for (const row of rows) row[0] = row[0].slice(0, 10);
  return csv(["date", "user", "project", "description", "hours"], rows);
};
export default handler;
