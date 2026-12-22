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
  // The save sends the name too. A long list takes several calls, so read the tag again: a name that a person gave it
  // meanwhile stays, and the next delivery of this event looks at it.
  const same = await ctx.clockify.tags.list({
    name: tag.name,
    "strict-name-search": true,
  });
  if (!same.some(({ id, archived }) => id === tag.id && !archived))
    throw new Error("The tag changed while the add-on read the list.");
  await ctx.clockify.tags.update({
    tagId: tag.id,
    body: tagUpdate.body(tag, taken ? { archived: true } : { name }),
  });
};
export default handler;
