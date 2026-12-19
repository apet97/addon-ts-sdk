import type { ActionHandler } from "../generated/handlers.js";
import { actor, fields, reply } from "../lib/actor.js";
import { retry } from "../lib/workflow.js";

const handler: ActionHandler<"actions.retry"> = async (ctx) => {
  const { period } = fields(ctx.body);
  return reply(await retry(await actor(ctx), period));
};
export default handler;
