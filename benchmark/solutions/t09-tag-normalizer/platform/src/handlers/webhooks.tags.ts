import { listAll } from "@apet97/clockify-addon-sdk/define";
import { tagUpdate } from "@apet97/clockify115-sdk/updates";
import type { WebhookHandler } from "../generated/handlers.js";

const normalise = (name: string) =>
  name.trim().replace(/ +/g, " ").toLowerCase();

/**
 * Read the tags as they are now. Rename the new tag to its normal name, or archive it when another tag
 * has that name. A repeated or late delivery finds a normal or archived tag and changes nothing. A
 * failed write fails the delivery, which Clockify sends again.
 */
const handler: WebhookHandler<"webhooks.tags"> = async (ctx) => {
  const tags = await listAll(ctx.clockify.tags.list);
  const tag = tags.find(({ id }) => id === ctx.payload.id);
  if (!tag || tag.archived) return;
  const name = normalise(tag.name);
  if (name === tag.name) return;
  const taken = tags.some(
    (other) => other.id !== tag.id && other.name === name,
  );
  await ctx.clockify.tags.update({
    tagId: tag.id,
    body: tagUpdate.body(tag, taken ? { archived: true } : { name }),
  });
};
export default handler;
