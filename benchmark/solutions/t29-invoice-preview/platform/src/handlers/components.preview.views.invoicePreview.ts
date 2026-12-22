import {
  billableAmount,
  entryMilliseconds,
  json,
  listAll,
  round,
  timeEntriesIn,
  viewerCalendar,
  workspaceCurrency,
} from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";

const QUARTER_HOUR_MS = 15 * 60_000;

// The view's ADMINS access level already answers 403 to anyone else.
const handler: ViewHandler<"components.preview.views.invoicePreview"> = async (
  ctx,
) => {
  const { clientId, from, to } = ctx.query;
  const { timeZone } = await viewerCalendar(ctx.clockify, ctx.claims);
  const projects = await listAll(ctx.clockify.projects.list);
  const names = new Map(
    projects.filter((p) => p.clientId === clientId).map((p) => [p.id, p.name]),
  );
  const lines = new Map<string, { hours: number; amount: number }>();
  for await (const entry of timeEntriesIn(
    ctx.clockify,
    ctx.days(from, to, timeZone),
    {
      types: ["REGULAR"],
    },
  )) {
    if (!entry.billable || !names.has(entry.projectId ?? "")) continue;
    // Bill the duration rounded up to the next quarter hour, at the entry's own rate.
    const hours = Math.ceil(entryMilliseconds(entry) / QUARTER_HOUR_MS) / 4;
    const line = lines.get(entry.projectId!) ?? { hours: 0, amount: 0 };
    line.hours += hours;
    line.amount += billableAmount(entry, hours);
    lines.set(entry.projectId!, line);
  }
  const rows = [...lines].map(([projectId, line]) => ({
    projectId,
    projectName: names.get(projectId)!,
    hours: line.hours,
    amount: round(line.amount),
  }));
  return json({
    currency: await workspaceCurrency(ctx.clockify),
    lines: rows,
    total: round(rows.reduce((sum, row) => sum + row.amount, 0)),
  });
};
export default handler;
