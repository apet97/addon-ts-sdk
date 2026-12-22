import { timeEntriesIn, writeOnce } from "@apet97/clockify-addon-sdk/define";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import type { JobHandler } from "../generated/handlers.js";
import { SWEEPS, type SweepData } from "../lib/sweeps.js";

const PASSES = 5;
const wanted = (entry: { description?: string | null }) =>
  !/#internal/i.test(entry.description ?? "");

const handler: JobHandler<"jobs.sweep"> = async (ctx) => {
  const { start, end, userIds } = ctx.data as SweepData;
  const inRange = (entry: { timeInterval: { start: string } }) => {
    const at = Date.parse(entry.timeInterval.start);
    return at >= Date.parse(start) && at < Date.parse(end);
  };
  const wrong = async () => {
    const found = [];
    for await (const entry of timeEntriesIn(
      ctx.clockify,
      { start, end },
      { userIds, running: true, types: "all" },
    ))
      if (entry.billable !== wanted(entry)) found.push(entry);
    return found;
  };
  let changed = 0;
  try {
    // A write answered 429 or 5xx may or may not be applied (AM-4), so it is never resent as such.
    // Each pass reads again and writes only what is still wrong; setting the flag again is harmless.
    const todo = await wrong();
    let left = todo;
    for (let pass = 1; left.length && pass <= PASSES; pass++) {
      for (const entry of left) {
        const timeEntryId = entry.id;
        await ctx.fence();
        // A person can edit or move the entry while the sweep writes others, so each send reads it again.
        await writeOnce(
          (current) =>
            ctx.clockify.timeEntries.update({
              timeEntryId,
              body: timeEntryUpdate.body(current, {
                billable: wanted(current),
              }),
            }),
          {
            read: async () => {
              const current = await ctx.clockify.timeEntries.get({
                timeEntryId,
              });
              return current.billable === wanted(current) || !inRange(current)
                ? undefined
                : current;
            },
          },
        );
      }
      left = await wrong();
    }
    changed = todo.length - left.length;
    if (left.length)
      throw new Error(`${left.length} entries are still not right.`);
  } catch (error) {
    await ctx.storage.put(SWEEPS, ctx.subjectId, { status: "failed", changed });
    throw error;
  }
  await ctx.storage.put(SWEEPS, ctx.subjectId, { status: "done", changed });
  return { changed };
};
export default handler;
