import { FormError } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { ActionHandler } from "../generated/handlers.js";
import { MAX_ENTRIES, readChoice, RUNS, type Run } from "../lib/runs.js";

const MAX_TEXT = 3000;

/** Start the fix of exactly the entries that the admin chose. */
const handler: ActionHandler<"components.fix.actions.apply"> = async (ctx) => {
  // The page of the last fix needs one row for each entry, also when a changed request names an entry twice.
  const chosen = ctx.body.entries.map(readChoice);
  const entries = [
    ...new Map(chosen.map((entry) => [entry?.id, entry])).values(),
  ];
  const text = ctx.body.text.trim();
  if (
    !entries.length ||
    entries.length > MAX_ENTRIES ||
    !entries.every((entry) => entry !== undefined)
  )
    throw new FormError({ entries: `Choose 1 to ${MAX_ENTRIES} entries.` });
  if (!text || text.length > MAX_TEXT)
    throw new FormError({ text: `Enter 1 to ${MAX_TEXT} characters.` });
  const run: Run = {
    id: crypto.randomUUID(),
    startedAt: ctx.now(),
    text,
    entries: entries.map((entry) => ({ ...entry, outcome: "waiting" })),
  };
  await ctx.storage.put(RUNS, run.id, { ...run });
  const started = await ctx.jobs.start("fix", { subjectId: run.id });
  if (started.status === "started")
    return {
      message: `The fix of ${entries.length} entries runs. Open the page again to see the outcome.`,
      run: run.id,
    };
  await ctx.storage.delete(RUNS, run.id);
  if (["already-running", "open-subject-exists"].includes(started.reason))
    return {
      status: "refused",
      message: "Another fix runs. Try again when it has ended.",
    };
  // The page has a text for each other reason, such as too many jobs of other workspaces.
  return { status: "refused", reason: started.reason };
};
export default handler;
