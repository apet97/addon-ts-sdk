import { HttpError, recordOrGone } from "@apet97/clockify-addon-sdk/define";
import type { ActionHandler } from "../generated/handlers.js";
import { addRow, forget, isSending, ownerOf, readRows } from "../lib/store.js";

/** The page gives an event as its ID and its original start. */
function isEvent(text: string) {
  try {
    const key = JSON.parse(text) as unknown;
    return (
      text.length <= 2000 &&
      Array.isArray(key) &&
      key.length === 2 &&
      key.every((part) => typeof part === "string")
    );
  } catch {
    return false;
  }
}

const handler: ActionHandler<"components.calendar.actions.choose"> = async (
  ctx,
) => {
  const { event, day, choice } = ctx.body;
  if (!isEvent(event) || (choice !== "out" && choice !== "in"))
    throw new HttpError(400, "Open the page again and use its buttons.");
  const owner = ownerOf(ctx);
  if (choice === "out") {
    const added = await addRow(owner, {
      occurrence: event,
      day,
      state: "out",
      written: "",
      changedAt: ctx.now(),
    });
    return {
      message: added
        ? "Left out. The event stays out, also when it moves."
        : "This event has an entry already, or you left it out before. Nothing changed.",
    };
  }
  let again = false;
  for (const row of await readRows(owner)) {
    if (
      row.occurrence !== event ||
      row.day !== day ||
      isSending(row, ctx.now())
    )
      continue;
    // An entry that is still there keeps its row, or the next accept would book the event twice.
    const { entryId } = row;
    if (
      entryId &&
      (await recordOrGone(() =>
        ctx.clockify.timeEntries.get({ timeEntryId: entryId }),
      ))
    )
      continue;
    await forget(owner, row);
    again = true;
  }
  return {
    message: again
      ? "The event is in the plan again. Nothing is written yet."
      : "Nothing changed.",
  };
};
export default handler;
