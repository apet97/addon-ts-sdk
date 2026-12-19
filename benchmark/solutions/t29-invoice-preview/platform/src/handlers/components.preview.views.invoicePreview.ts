import { json } from "@apet97/clockify-addon-sdk/define";
import { iterPages, type PaginatedRequest } from "@apet97/clockify115-sdk/iter";
import type { ViewHandler } from "../generated/handlers.js";
import { DAY, dayRange } from "../lib/days.js";

const complete = { pageSize: 50, maxPages: 1000 };
const QUARTER_MS = 15 * 60_000;

const handler: ViewHandler<"components.preview.views.invoicePreview"> = async (
  ctx,
) => {
  const role = String(ctx.claims.workspaceRole ?? "");
  if (role !== "OWNER" && role !== "ADMIN")
    return json({ message: "Only owners and admins may see invoices." }, 403);
  const clientId = ctx.request.query?.get("clientId");
  const from = ctx.request.query?.get("from");
  const to = ctx.request.query?.get("to");
  if (
    !clientId ||
    !from ||
    !to ||
    !DAY.test(from) ||
    !DAY.test(to) ||
    from > to
  )
    return json({ message: "Send clientId, from and to as YYYY-MM-DD." }, 400);
  const [lower, upper] = dayRange(
    from,
    to,
    String(ctx.claims.timezone ?? "UTC"),
  );
  const workspace = (await ctx.clockify.workspaces.get()) as Record<
    string,
    any
  >;
  let currency: string | undefined =
    workspace.currencies?.find((item: any) => item.isDefault)?.code ??
    workspace.currencyCode ??
    workspace.hourlyRate?.currency;
  const names = new Map<string, string>();
  for await (const { items } of iterPages(
    (page: PaginatedRequest) => ctx.clockify.projects.list({ ...page }),
    {},
    complete,
  ))
    for (const project of items)
      if (project.clientId === clientId) names.set(project.id, project.name);
  const lines = new Map<string, { minutes: number; cents: number }>();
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
          ctx.clockify.timeEntries.listForUser({ ...page, userId: user.id }),
        {},
        complete,
      ))
        for (const entry of items as any[]) {
          if (
            !entry.billable ||
            !names.has(entry.projectId) ||
            !entry.timeInterval.end
          )
            continue;
          const start = Date.parse(entry.timeInterval.start);
          if (start < lower || start >= upper) continue;
          const minutes =
            Math.ceil(
              (Date.parse(entry.timeInterval.end) - start) / QUARTER_MS,
            ) * 15;
          currency ??= entry.hourlyRate?.currency;
          const line = lines.get(entry.projectId) ?? { minutes: 0, cents: 0 };
          line.minutes += minutes;
          line.cents += ((entry.hourlyRate?.amount ?? 0) * minutes) / 60;
          lines.set(entry.projectId, line);
        }
  const result = [...lines]
    .filter(([, line]) => line.minutes > 0)
    .map(([projectId, line]) => ({
      projectId,
      projectName: names.get(projectId)!,
      hours: line.minutes / 60,
      amount: Math.round(line.cents) / 100,
    }))
    .sort((a, b) => a.projectName.localeCompare(b.projectName));
  const total =
    Math.round(result.reduce((sum, line) => sum + line.amount * 100, 0)) / 100;
  return json({ currency: currency ?? "USD", lines: result, total });
};
export default handler;
