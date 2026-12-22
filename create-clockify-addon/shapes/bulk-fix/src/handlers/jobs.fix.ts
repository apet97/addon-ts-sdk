import { isClockifyNotFound } from "@apet97/clockify-addon-sdk/clockify115";
import { writeOnce } from "@apet97/clockify-addon-sdk/define";
import { classifyClockifyError } from "@apet97/clockify115-sdk/errors";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import type { Context } from "../generated/context.js";
import type { JobHandler } from "../generated/handlers.js";
import { change, wrong } from "../lib/rule.js";
import { RUNS, type Outcome, type Run } from "../lib/runs.js";

/** Fix one entry. Each send reads it again, so what a person changed since the preview stays. */
async function fix(
  { clockify }: Context["jobs.fix"],
  timeEntryId: string,
  text: string,
): Promise<Outcome> {
  let deleted = false as boolean;
  const read = async () => {
    try {
      return await clockify.timeEntries.get({ timeEntryId });
    } catch (error) {
      if (!(await isClockifyNotFound(error))) throw error;
      deleted = true;
      return undefined;
    }
  };
  const result = await writeOnce(
    (entry) =>
      clockify.timeEntries.update({
        timeEntryId,
        body: timeEntryUpdate.body(entry, change(text)),
      }),
    {
      read: async () => {
        const entry = await read();
        return entry && wrong(entry) ? entry : undefined;
      },
      readBack: async () => {
        const entry = await read();
        return entry && !wrong(entry) ? entry : undefined;
      },
    },
  );
  switch (result.status) {
    case "applied":
      return "fixed";
    case "not-needed":
      return deleted ? "deleted" : "already right";
    case "refused":
      return `refused: ${result.message}`;
    case "not-sent":
    case "rate-limited":
      return "not sent";
    case "unresolved":
      return "unknown";
  }
}

const handler: JobHandler<"jobs.fix"> = async (ctx) => {
  const run = (await ctx.storage.get<Run>(RUNS, ctx.subjectId))?.value;
  if (!run) return { status: "nothing to fix" };
  const entries = [...run.entries];
  for (const [index, entry] of run.entries.entries()) {
    if (entry.outcome !== "waiting") continue;
    const outcome = await fix(ctx, entry.id, run.text).catch(
      (error: unknown): Outcome => {
        // Clockify did not answer the read, so nothing was sent. The other entries still get their fix.
        if (!classifyClockifyError(error)) throw error;
        return "not sent";
      },
    );
    entries[index] = { ...entry, outcome };
    await ctx.fence();
    await ctx.storage.put(RUNS, run.id, { ...run, entries });
  }
  return { status: "done", entries: entries.length };
};
export default handler;
