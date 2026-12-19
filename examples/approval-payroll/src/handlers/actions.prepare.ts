import type { ActionHandler } from "../generated/handlers.js";
import { actor, reply } from "../lib/actor.js";
import { prepare } from "../lib/workflow.js";

const handler: ActionHandler<"actions.prepare"> = async (ctx) => {
  const { period } = (ctx.body ?? {}) as Record<string, unknown>;
  return reply(await prepare(await actor(ctx), period));
};
export default handler;
