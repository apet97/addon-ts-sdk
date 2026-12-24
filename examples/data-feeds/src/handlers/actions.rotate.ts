import { parseForm } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { ActionHandler } from "../generated/handlers.js";
import { ownerHasAccess } from "../lib/access.js";
import { FEEDS, type FeedDefinition } from "../lib/feeds.js";
import { feedFields } from "../lib/forms.js";

/** Issue a new URL for a feed. The previous URL stops working at once. */
const handler: ActionHandler<"actions.rotate"> = async (ctx) => {
  const { feed } = parseForm(feedFields, ctx.body);
  const saved = await ctx.storage.get<FeedDefinition>(FEEDS, feed);
  if (!saved) return { message: "No feed has this ID.", rotated: false };
  const note = (await ownerHasAccess(ctx.clockify, saved.value.owner))
    ? ""
    : " It gives no data now: the admin who made this feed is not an admin of the workspace. Ask an admin to make it again.";
  // The last step, because it stops the old address. When the read above fails, that one still works.
  const url = await ctx.links.url("feed", { subject: feed });
  return {
    message: `The previous URL no longer works. The new URL, shown only now: ${url}${note}`,
    rotated: true,
    url,
  };
};
export default handler;
