import { json } from "@apet97/clockify-addon-sdk/define";
import type { ActionHandler } from "../generated/handlers.js";

const handler: ActionHandler<"components.tags.actions.archiveTag"> = async (
  ctx,
) => {
  const role = String(ctx.claims.workspaceRole ?? "");
  if (role !== "OWNER" && role !== "ADMIN")
    return json({ message: "Only admins can archive tags." }, 403);
  const name = (ctx.body as { name?: unknown } | undefined)?.name;
  if (typeof name !== "string" || !name)
    return json({ message: "Send the tag name." }, 400);
  const tag = (
    await ctx.clockify.tags.list({ name, "strict-name-search": true })
  ).find((item) => item.name === name);
  if (!tag) return json({ message: "No tag has that name." }, 404);
  await ctx.clockify.tags.update({
    tagId: tag.id,
    name: tag.name,
    archived: true,
  });
  return json({ archived: true, tagId: tag.id });
};
export default handler;
