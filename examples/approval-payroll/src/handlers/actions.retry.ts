import type { ActionHandler } from "../generated/handlers.js";
import { formBody } from "../lib/form.js";
import { actor, reply } from "../lib/actor.js";
import { retry } from "../lib/workflow.js";

const handler: ActionHandler<"actions.retry"> = async (ctx) => {
  const { period } = formBody(ctx.body);
  return reply(await retry(await actor(ctx), period));
};
export default handler;
