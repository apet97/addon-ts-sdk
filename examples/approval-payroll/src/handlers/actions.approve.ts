import type { ActionHandler } from "../generated/handlers.js";
import { actor, reply } from "../lib/actor.js";
import { approve } from "../lib/workflow.js";

const handler: ActionHandler<"actions.approve"> = async (ctx) => {
  const { period, digest } = (ctx.body ?? {}) as Record<string, unknown>;
  return reply(await approve(await actor(ctx), period, digest));
};
export default handler;
