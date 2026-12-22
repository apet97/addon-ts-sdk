import { FormError } from "@apet97/clockify-addon-sdk/ui/blocks";
import { startOfDayIn } from "@apet97/clockify115-sdk/dates";
import type { ActionHandler } from "../generated/handlers.js";
import { ALERTS, percentsOf, SETTINGS } from "../lib/config.js";

const handler: ActionHandler<"components.alerts.actions.configure"> = async (
  ctx,
) => {
  const errors: Record<string, string> = {};
  const percents = percentsOf(ctx.body.percents);
  if (!percents)
    errors.percents =
      "Enter up to 10 whole percentages from 1 to 1000, separated by commas.";
  const destination = ctx.body.destination?.trim() || null;
  const problem = destination && ctx.outside.alerts.problem(destination);
  if (problem) errors.destination = `Enter a public https address: ${problem}.`;
  const { timeZone } = ctx.body;
  try {
    startOfDayIn("2000-01-01", timeZone);
  } catch {
    errors.timeZone = "Enter a time zone such as Europe/Berlin.";
  }
  if (!percents || Object.keys(errors).length) throw new FormError(errors);
  await ctx.storage.put(SETTINGS, ALERTS, {
    percents: [...percents],
    destination,
    timeZone,
    savedAt: ctx.now(),
  });
  return { message: "Saved. The next check uses these settings." };
};
export default handler;
