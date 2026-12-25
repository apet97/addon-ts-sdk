import { json, listAll } from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";

const handler: ViewHandler<"views.tags"> = async (ctx) => {
  const tags = await listAll(ctx.clockify.tags.list);
  return json({ tags: tags.map(({ id, name }) => ({ id, name })) });
};
export default handler;
