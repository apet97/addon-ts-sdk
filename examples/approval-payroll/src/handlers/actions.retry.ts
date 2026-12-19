import type { ActionHandler } from "../generated/handlers.js";
import { actor, reply } from "../lib/actor.js";
import { retry } from "../lib/workflow.js";

const handler: ActionHandler<"actions.retry"> = async (ctx) => {
  const { period } = (ctx.body ?? {}) as Record<string, unknown>;
  return reply(await retry(await actor(ctx), period));
};
export default handler;
