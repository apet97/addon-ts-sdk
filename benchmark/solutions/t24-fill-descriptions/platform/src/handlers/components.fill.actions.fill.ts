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
  const window = ctx.days(start, end);
  const blank = async () => {
    const found = [];
    for await (const entry of timeEntriesIn(ctx.clockify, window, {
      userId: ctx.userId,
    }))
      if (!entry.description) found.push(entry);
    return found;
  };
  // A write answered 429 may or may not be applied (AM-4), so it is never resent as such. Each pass
  // reads again and writes only what is still blank; an update found missing is safe to send again.
  const todo = await blank();
  let left = todo;
  for (let pass = 1; left.length && pass <= PASSES; pass++) {
    for (const entry of left)
      await writeOnce(() =>
        ctx.clockify.timeEntries.update({
          timeEntryId: entry.id,
          body: timeEntryUpdate.body(entry, { description: text }),
        }),
      );
    left = await blank();
  }
  const updated = todo.length - left.length;
  if (left.length)
    return json({ updated, message: "Some entries are still blank." }, 503);
  return json({ updated });
};
export default handler;
