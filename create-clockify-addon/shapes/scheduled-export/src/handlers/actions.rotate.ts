import { parseForm } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { ActionHandler } from "../generated/handlers.js";
import { FEEDS, type FeedDefinition } from "../lib/feeds.js";
import { feedFields } from "../lib/forms.js";

/** Issue a new URL for a feed. The previous URL stops working at once. */
const handler: ActionHandler<"actions.rotate"> = async (ctx) => {
  const { feed } = parseForm(feedFields, ctx.body);
  const saved = await ctx.storage.get<FeedDefinition>(FEEDS, feed);
  if (!saved) return { message: "No feed has this ID.", rotated: false };
  const url = await ctx.links.url("feed", { subject: feed });
  return {
    message: `The previous URL no longer works. The new URL, shown only now: ${url}`,
    rotated: true,
    url,
  };
};
export default handler;
