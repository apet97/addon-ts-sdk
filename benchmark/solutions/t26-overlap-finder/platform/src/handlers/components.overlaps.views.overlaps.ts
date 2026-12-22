import {
  isAdmin,
  json,
  timeEntriesIn,
  viewerCalendar,
} from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";

type Span = { id: string; start: number; end: number };

const handler: ViewHandler<"components.overlaps.views.overlaps"> = async (
  ctx,
) => {
  const { timeZone } = await viewerCalendar(ctx.clockify, ctx.claims);
  const window = ctx.days(ctx.query.from, ctx.query.to, timeZone);
  const people = isAdmin(ctx) ? {} : { userId: ctx.userId };
  const spans = new Map<string, Span[]>();
  for await (const entry of timeEntriesIn(ctx.clockify, window, {
    ...people,
    types: "all",
  })) {
    const list = spans.get(entry.userId) ?? [];
    const { start, end } = entry.timeInterval;
    list.push({
      id: entry.id,
      start: Date.parse(start),
      end: Date.parse(end!),
    });
    spans.set(entry.userId, list);
  }
  const overlaps = [];
  for (const [userId, list] of spans) {
    list.sort((a, b) => a.start - b.start || a.end - b.end);
    for (const [i, first] of list.entries())
      for (const later of list.slice(i + 1)) {
        if (later.start >= first.end) break;
        const shared = Math.min(first.end, later.end) - later.start;
        if (shared <= 0) continue; // an empty entry covers no time
        overlaps.push({
          userId,
          entryIds: [first.id, later.id],
          minutes: Math.floor(shared / 60_000),
        });
      }
  }
  return json({ overlaps });
};
export default handler;
