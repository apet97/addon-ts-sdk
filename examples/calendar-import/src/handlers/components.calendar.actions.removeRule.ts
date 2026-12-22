import { HttpError } from "@apet97/clockify-addon-sdk/define";
import type { ActionHandler } from "../generated/handlers.js";
import { ownerOf, removeRule } from "../lib/store.js";

const handler: ActionHandler<"components.calendar.actions.removeRule"> = async (
  ctx,
) => {
  if (!(await removeRule(ownerOf(ctx), ctx.body.keyword)))
    throw new HttpError(404, "You have no such rule. Open the page again.");
  return { message: `Removed the rule ${ctx.body.keyword}.` };
};
export default handler;
