import { FormError, parseForm } from "@apet97/clockify-addon-sdk/ui/blocks";
import { startOfDayIn } from "@apet97/clockify115-sdk/dates";
import type { ActionHandler } from "../generated/handlers.js";
import {
  ALERTS,
  configOf,
  MIN_SECRET_LENGTH,
  percentsOf,
  SETTINGS,
  settingsFields,
  SIGNING_SECRET,
} from "../lib/config.js";

const handler: ActionHandler<"actions.configure"> = async (ctx) => {
  const signed = (await ctx.secrets.get(SIGNING_SECRET)) !== undefined;
  const values = parseForm(settingsFields(signed), ctx.body);
  const { secret, timeZone } = values;
  const errors: Record<string, string> = {};
  const percents = percentsOf(values.percents);
  if (!percents)
    errors.percents =
      "Enter up to 10 whole percentages from 1 to 1000, separated by commas.";
  const destination = values.destination.trim() || null;
  const problem = destination && ctx.outside.alerts.problem(destination);
  if (problem) errors.destination = `Enter a public https address: ${problem}.`;
  const typed = secret.kind === "replace" ? secret.secret.trim() : undefined;
  if (
    typed === undefined
      ? destination && (secret.kind === "clear" || !signed)
      : typed.length < MIN_SECRET_LENGTH
  )
    errors.secret = `Enter a signing secret of at least ${MIN_SECRET_LENGTH} characters.`;
  try {
    startOfDayIn("2000-01-01", timeZone);
  } catch {
    errors.timeZone = "Enter a time zone such as Europe/Berlin.";
  }
  if (!percents || Object.keys(errors).length) throw new FormError(errors);
  // The secret comes before the address that needs it, and leaves after it.
  if (typed !== undefined) await ctx.secrets.put(SIGNING_SECRET, typed);
  const saves = (await configOf(ctx.storage))?.saves ?? 0;
  await ctx.storage.put(SETTINGS, ALERTS, {
    percents: [...percents],
    destination,
    timeZone,
    savedAt: ctx.now(),
    saves: saves + 1,
  });
  if (secret.kind === "clear") await ctx.secrets.delete(SIGNING_SECRET);
  return { message: "Saved. The next check uses these settings." };
};
export default handler;
