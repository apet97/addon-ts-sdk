import { json } from "@apet97/clockify-addon-sdk/define";
import { iterPages, type PaginatedRequest } from "@apet97/clockify115-sdk/iter";
import type { ViewHandler } from "../generated/handlers.js";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const complete = { pageSize: 50, maxPages: 200 };

const handler: ViewHandler<"components.hours.views.hoursByProject"> = async (
  ctx,
) => {
  const start = ctx.request.query?.get("start");
  const end = ctx.request.query?.get("end");
  if (!start || !end || !DAY.test(start) || !DAY.test(end))
    return json({ message: "Send start and end as YYYY-MM-DD." }, 400);
  const from = Date.parse(`${start}T00:00:00Z`);
  // Deliberate defect: treats the end date as exclusive.
  const until = Date.parse(`${end}T00:00:00Z`);
  const names = new Map<string, string>();
  for await (const { items } of iterPages(
    (page: PaginatedRequest) => ctx.clockify.projects.list({ ...page }),
    {},
    complete,
  ))
    for (const project of items) names.set(project.id, project.name);
  const seconds = new Map<string | null, number>();
  for await (const { items: users } of iterPages(
    (page: PaginatedRequest) =>
      ctx.clockify.users.list({
        ...page,
        "include-roles": false,
        status: "ALL",
      }),
    {},
    complete,
  ))
    for (const user of users)
      for await (const { items } of iterPages(
        (page: PaginatedRequest) =>
          ctx.clockify.timeEntries.listForUser({
            ...page,
            userId: user.id,
            start: new Date(from).toISOString(),
            end: new Date(until).toISOString(),
          }),
        {},
        complete,
      ))
        for (const entry of items) {
          const begin = Date.parse(entry.timeInterval.start);
          if (!entry.timeInterval.end || begin < from || begin >= until)
            continue;
          const key = entry.projectId || null;
          const length = (Date.parse(entry.timeInterval.end) - begin) / 1000;
          seconds.set(key, (seconds.get(key) ?? 0) + length);
        }
  const projects = [...seconds]
    .map(([projectId, total]) => ({
      projectId,
      projectName: projectId
        ? (names.get(projectId) ?? projectId)
        : "No project",
      hours: Math.round(total / 36) / 100,
    }))
    .sort(
      (a, b) => b.hours - a.hours || a.projectName.localeCompare(b.projectName),
    );
  return json({ projects });
};
export default handler;
