import type { ActionHandler } from "../generated/handlers.js";
import { actor, fields, reply } from "../lib/actor.js";
import { confirm } from "../lib/workflow.js";

const handler: ActionHandler<"actions.confirm"> = async (ctx) => {
  const { period, digest } = fields(ctx.body);
  return reply(await confirm(await actor(ctx), period, digest));
};
export default handler;
