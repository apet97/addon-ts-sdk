/** A file of an add-on that reads the entries of a period, `window`, and counts those that `keep` takes. */
export const reader = (name: string, window: string, keep: string, given = "entries") => `
import { timeEntriesIn } from "@apet97/clockify-addon-sdk/define";
import { localPeriod } from "@apet97/clockify115-sdk/dates";
import type { ViewHandler } from "../generated/handlers.js";

export async function ${name}(ctx: Parameters<ViewHandler<"views.lastWeek">>[0]) {
  const week = localPeriod(new Date(ctx.now() - 7 * 86_400_000).toISOString().slice(0, 10), {
    timeZone: "UTC",
    period: "week",
    weekStart: "MONDAY",
  });
  const noon = (day: string) => day.slice(0, 10) + "T12:00:00Z";
  let entries = 0;
  for await (const entry of timeEntriesIn(ctx.clockify, ${window}, { types: "all" }))
    if (${keep}) entries++;
  return { entries: ${given}, from: noon(week.start) };
}
`;
