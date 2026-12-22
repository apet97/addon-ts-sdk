import { FormError, parseForm } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { ActionHandler } from "../generated/handlers.js";
import { choices } from "../lib/choices.js";
import {
  FEEDS,
  FeedInputError,
  MAX_FEEDS,
  feeds,
  parseDefinition,
  type FeedDefinition,
} from "../lib/feeds.js";
import { definitionFields } from "../lib/forms.js";

const handler: ActionHandler<"actions.create"> = async (ctx) => {
  const fields = definitionFields(await choices(ctx.clockify));
  let parsed;
  try {
    parsed = parseDefinition(parseForm(fields, ctx.body));
  } catch (error) {
    if (error instanceof FeedInputError) throw new FormError(error.errors);
    throw error;
  }
  if ((await feeds(ctx.storage)).length >= MAX_FEEDS)
    throw new FormError({
      name: `Remove a feed first; the limit is ${MAX_FEEDS}.`,
    });
  const feed: FeedDefinition = {
    ...parsed,
    id: crypto.randomUUID(),
    owner: ctx.userId,
    createdAt: ctx.now(),
  };
  await ctx.storage.put(FEEDS, feed.id, feed as never, { expectedRevision: 0 });
  const url = await ctx.links.url("feed", { subject: feed.id });
  return {
    message: `Created feed ${feed.id}. Its URL, shown only now: ${url}`,
    feed: feed.id,
    url,
  };
};
export default handler;
