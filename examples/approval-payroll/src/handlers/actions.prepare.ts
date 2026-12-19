import type { ActionHandler } from "../generated/handlers.js";
import { formBody } from "../lib/form.js";
import { actor, reply } from "../lib/actor.js";
import { prepare } from "../lib/workflow.js";

const handler: ActionHandler<"actions.prepare"> = async (ctx) => {
  const { period } = formBody(ctx.body);
  return reply(await prepare(await actor(ctx), period));
};
export default handler;
