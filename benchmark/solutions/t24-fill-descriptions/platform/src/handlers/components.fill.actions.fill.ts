import {
  json,
  timeEntriesIn,
  writeOnce,
} from "@apet97/clockify-addon-sdk/define";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import type { ActionHandler } from "../generated/handlers.js";

const PASSES = 4;

const handler: ActionHandler<"components.fill.actions.fill"> = async (ctx) => {
  const { start, end, text } = ctx.body;
  const window = ctx.days(start, end, "UTC");
  const blank = async () => {
    const found = [];
    for await (const entry of timeEntriesIn(ctx.clockify, window, {
      userId: ctx.userId,
      types: "all",
    }))
      if (!entry.description) found.push(entry);
    return found;
  };
  // A write answered 429 may or may not be applied (AM-4), so it is never resent as such. Each pass
  // reads again and writes only what is still blank; an update found missing is safe to send again.
  const todo = await blank();
  let left = todo;
  for (let pass = 1; left.length && pass <= PASSES; pass++) {
    for (const { id: timeEntryId } of left)
      // The person can edit the entry while the write waits after a 429, so each send reads it again.
      await writeOnce(
        (current) =>
          ctx.clockify.timeEntries.update({
            timeEntryId,
            body: timeEntryUpdate.body(current, { description: text }),
          }),
        {
          read: async () => {
            const current = await ctx.clockify.timeEntries.get({ timeEntryId });
            return current.description ? undefined : current;
          },
        },
      );
    left = await blank();
  }
  const updated = todo.length - left.length;
  if (left.length)
    return json({ updated, message: "Some entries are still blank." }, 503);
  return json({ updated });
};
export default handler;
