import { projectNames } from "@apet97/clockify-addon-sdk/define";
import { FormError, parseForm } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { ActionHandler } from "../generated/handlers.js";
import { limitFields, LIMITS, type Limit } from "../lib/config.js";

const MAX_HOURS = 100_000;

/** Set the limit of a project from now on. 0 hours removes it. */
const handler: ActionHandler<"actions.limit"> = async (ctx) => {
  const names = await projectNames(ctx.clockify);
  const { project, hours } = parseForm(limitFields(names), ctx.body);
  if (hours < 0 || hours > MAX_HOURS)
    throw new FormError({ hours: `Enter 0 to ${MAX_HOURS} hours.` });
  const savedAt = ctx.now();
  await ctx.storage.put(LIMITS, `${project} ${savedAt}`, {
    savedAt,
    projectId: project,
    hours,
  } satisfies Limit);
  return {
    message: hours
      ? `${names.get(project)} has a limit of ${hours} hours for each month.`
      : `${names.get(project)} has no limit.`,
  };
};
export default handler;
