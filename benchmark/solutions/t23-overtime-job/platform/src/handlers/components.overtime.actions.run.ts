import {
  dayWindow,
  HttpError,
  json,
  readBody,
} from "@apet97/clockify-addon-sdk/define";
import type { ActionHandler } from "../generated/handlers.js";
import { lastDay } from "../lib/overtime.js";

const handler: ActionHandler<"components.overtime.actions.run"> = async (
  ctx,
) => {
  // The spec declares no body for this action: with a declared body the generated code does not type-check.
  const { weekStart } = readBody({ weekStart: "date" }, ctx.body);
  const week = dayWindow(weekStart, lastDay(weekStart), "UTC");
  // One subject for each week, so a second request for a week under way starts no second run.
  const started = await ctx.jobs.start("overtime", {
    subjectId: weekStart,
    data: { weekStart, ...week },
  });
  if (started.status !== "started" && started.reason !== "already-running")
    throw new HttpError(409, "The check could not start.");
  return json({ weekStart }, 202);
};
export default handler;
