import { json } from "@apet97/clockify-addon-sdk/define";
import type { ActionHandler } from "../generated/handlers.js";

const handler: ActionHandler<"actions.addTag"> = async (ctx) => {
  const { id, name } = await ctx.clockify.tags.create({
    body: { name: ctx.body.name },
  });
  return json({ id, name }, 201);
};
export default handler;
