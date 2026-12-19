import type { ActionHandler } from "../generated/handlers.js";
import { formBody } from "../lib/form.js";
import { actor, reply } from "../lib/actor.js";
import { confirm } from "../lib/workflow.js";

const handler: ActionHandler<"actions.confirm"> = async (ctx) => {
  const { period, digest } = formBody(ctx.body);
  return reply(await confirm(await actor(ctx), period, digest));
};
export default handler;
