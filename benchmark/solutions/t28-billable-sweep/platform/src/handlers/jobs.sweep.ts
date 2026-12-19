import { iterPages, type PaginatedRequest } from "@apet97/clockify115-sdk/iter";
import type { JobHandler } from "../generated/handlers.js";
import { retrying } from "../lib/retry.js";
import { SWEEPS, type SweepData } from "../lib/sweeps.js";

const complete = { pageSize: 50, maxPages: 1000 };

const handler: JobHandler<"jobs.sweep"> = async (ctx) => {
  const { from, until, userIds } = ctx.data as SweepData;
  const { clockify } = ctx;
  let changed = 0;
  try {
    for (const userId of userIds) {
      const list = (ranged: boolean) =>
        iterPages(
          (page: PaginatedRequest) =>
            retrying(
              () =>
                clockify.timeEntries.listForUser({
                  ...page,
                  userId,
                  ...(ranged && {
                    start: new Date(from).toISOString(),
                    end: new Date(until).toISOString(),
                  }),
                }),
              { repeatable: true },
            ),
          {},
          complete,
        );
      const entries: any[] = [];
      try {
        for await (const { items } of list(true)) entries.push(...items);
      } catch (error) {
        // The twin cannot filter every range; read every entry instead.
        if ((error as { statusCode?: number }).statusCode !== 501) throw error;
        entries.length = 0;
        for await (const { items } of list(false)) entries.push(...items);
      }
      for (const entry of entries) {
        const start = Date.parse(entry.timeInterval.start);
        if (start < from || start >= until) continue;
        const wanted = !/#internal/i.test(entry.description ?? "");
        if (entry.billable === wanted) continue;
        await ctx.fence();
        await retrying(
          () =>
            clockify.timeEntries.update({
              timeEntryId: entry.id,
              start: entry.timeInterval.start,
              ...(entry.timeInterval.end && { end: entry.timeInterval.end }),
              billable: wanted,
              description: entry.description ?? "",
              ...(entry.projectId && { projectId: entry.projectId }),
              ...(entry.taskId && { taskId: entry.taskId }),
              ...(entry.tagIds?.length && { tagIds: entry.tagIds }),
              ...(entry.type && { type: entry.type }),
            } as never),
          { repeatable: true },
        );
        changed++;
      }
    }
  } catch (error) {
    await ctx.storage.put(SWEEPS, ctx.subjectId, { status: "failed", changed });
    throw error;
  }
  await ctx.storage.put(SWEEPS, ctx.subjectId, { status: "done", changed });
  return { changed };
};
export default handler;
