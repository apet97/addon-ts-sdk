import { json } from "@apet97/clockify-addon-sdk/define";
import { iterPages, type PaginatedRequest } from "@apet97/clockify115-sdk/iter";
import type { ViewHandler } from "../generated/handlers.js";
import { DAY, dayRange } from "../lib/days.js";

const complete = { pageSize: 50, maxPages: 1000 };

type Row = { id: string; userId: string; start: number; end: number };

function overlapsOf(rows: Row[]) {
  rows.sort((a, b) => a.start - b.start || a.end - b.end);
  const found = [];
  for (let i = 0; i < rows.length; i++)
    for (let j = i + 1; j < rows.length && rows[j].start < rows[i].end; j++) {
      const shared = Math.min(rows[i].end, rows[j].end) - rows[j].start;
      if (shared > 0)
        found.push({
          userId: rows[i].userId,
          entryIds: [rows[i].id, rows[j].id],
          minutes: Math.floor(shared / 60_000),
        });
    }
  return found;
}

const handler: ViewHandler<"components.overlaps.views.overlaps"> = async (
  ctx,
) => {
  const from = ctx.request.query?.get("from");
  const to = ctx.request.query?.get("to");
  if (!from || !to || !DAY.test(from) || !DAY.test(to) || from > to)
    return json({ message: "Send from and to as YYYY-MM-DD." }, 400);
  const [lower, upper] = dayRange(
    from,
    to,
    String(ctx.claims.timezone ?? "UTC"),
  );
  const role = String(ctx.claims.workspaceRole ?? "");
  const people: string[] = [];
  if (role === "OWNER" || role === "ADMIN") {
    for await (const { items } of iterPages(
      (page: PaginatedRequest) =>
        ctx.clockify.users.list({
          ...page,
          "include-roles": false,
          status: "ALL",
        }),
      {},
      complete,
    ))
      people.push(...items.map((user) => user.id));
  } else people.push(String(ctx.claims.user));
  const overlaps = [];
  for (const userId of people) {
    const rows: Row[] = [];
    for await (const { items } of iterPages(
      (page: PaginatedRequest) =>
        ctx.clockify.timeEntries.listForUser({ ...page, userId }),
      {},
      complete,
    ))
      for (const entry of items) {
        const start = Date.parse(entry.timeInterval.start);
        if (!entry.timeInterval.end || start < lower || start >= upper)
          continue;
        rows.push({
          id: entry.id,
          userId,
          start,
          end: Date.parse(entry.timeInterval.end),
        });
      }
    overlaps.push(...overlapsOf(rows));
  }
  return json({ overlaps });
};
export default handler;
