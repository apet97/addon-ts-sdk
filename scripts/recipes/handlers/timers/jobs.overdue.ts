import {
  hoursToMilliseconds,
  listAll,
  stopTimer,
} from "@apet97/clockify-addon-sdk/define";
import type { JobHandler } from "../generated/handlers.js";

const LONGEST = hoursToMilliseconds(12);

const handler: JobHandler<"jobs.overdue"> = async (ctx) => {
  const running = await listAll(ctx.clockify.timeEntries.listInProgress);
  const results = [];
  for (const { id, userId, timeInterval } of running) {
    if (!id || !userId || !timeInterval?.start) continue;
    const end = Date.parse(timeInterval.start) + LONGEST;
    if (end > ctx.now()) continue;
    const timer = {
      id,
      userId,
      timeInterval: { start: timeInterval.start },
    };
    const stopped = await stopTimer(ctx.clockify, timer, { end });
    // The person had just started another timer, and Clockify ended that one. Keep a note that their page shows, so
    // that they start it again.
    if (stopped.status === "other-stopped")
      await ctx.storage.put("endedTimers", userId, { at: ctx.now() });
    // The timer runs on until the person completes the entry. Keep Clockify's reason for their page.
    if (stopped.status === "refused")
      await ctx.storage.put("timersNotStopped", userId, {
        entryId: id,
        reason: stopped.message,
      });
    // "not-running" needs nothing. After any other status the timer can still run, and the next run looks again.
    results.push({ id, status: stopped.status });
  }
  return { results };
};
export default handler;
