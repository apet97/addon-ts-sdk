import type { ActionHandler } from "../generated/handlers.js";
import { actor, fields, reply } from "../lib/actor.js";
import { prepare } from "../lib/workflow.js";

const handler: ActionHandler<"actions.prepare"> = async (ctx) => {
  const { period } = fields(ctx.body);
  return reply(await prepare(await actor(ctx), period));
};
export default handler;
