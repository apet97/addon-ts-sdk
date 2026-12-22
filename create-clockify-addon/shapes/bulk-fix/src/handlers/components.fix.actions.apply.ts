import { FormError } from "@apet97/clockify-addon-sdk/ui/blocks";
import { looksLikeClockifyId } from "@apet97/clockify115-sdk/resolve";
import type { ActionHandler } from "../generated/handlers.js";
import { MAX_ENTRIES, RUNS, type Run } from "../lib/runs.js";

const MAX_TEXT = 3000;

/** Start the fix of exactly the entries that the admin chose. */
const handler: ActionHandler<"components.fix.actions.apply"> = async (ctx) => {
  const entries = [...new Set(ctx.body.entries)];
  const text = ctx.body.text.trim();
  if (
    !entries.length ||
    entries.length > MAX_ENTRIES ||
    !entries.every(looksLikeClockifyId)
  )
    throw new FormError({ entries: `Choose 1 to ${MAX_ENTRIES} entries.` });
  if (!text || text.length > MAX_TEXT)
    throw new FormError({ text: `Enter 1 to ${MAX_TEXT} characters.` });
  const run: Run = {
    id: crypto.randomUUID(),
    startedAt: ctx.now(),
    text,
    outcomes: Object.fromEntries(entries.map((id) => [id, "waiting"])),
  };
  await ctx.storage.put(RUNS, run.id, { ...run });
  const started = await ctx.jobs.start("fix", { subjectId: run.id });
  if (started.status === "started")
    return {
      message: `The fix of ${entries.length} entries runs. Open the page again to see the outcome.`,
      run: run.id,
    };
  await ctx.storage.delete(RUNS, run.id);
  return { message: "Another fix runs. Try again when it has ended." };
};
export default handler;
