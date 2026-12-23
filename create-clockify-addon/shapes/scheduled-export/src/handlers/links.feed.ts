import { httpResponse } from "@apet97/clockify-addon-sdk/define";
import type { LinkHandler } from "../generated/handlers.js";
import { ownerHasAccess } from "../lib/access.js";
import { FEEDS, type FeedDefinition } from "../lib/feeds.js";
import { csvOf } from "../lib/rows.js";

const refuse = (status: number, body: string) =>
  httpResponse({
    status,
    headers: { "content-type": "text/plain; charset=utf-8" },
    body,
  });

/** Serve one export to its current address, with the access of the admin who made it. */
const handler: LinkHandler<"links.feed"> = async (ctx) => {
  const saved = await ctx.storage.get<FeedDefinition>(FEEDS, ctx.subject);
  if (!saved) return refuse(404, "This export was removed.");
  const feed = saved.value;
  if (!(await ownerHasAccess(ctx.clockify, feed.owner)))
    return refuse(
      403,
      "The admin who made this export is not an admin of the workspace now. Ask an admin to make it again.",
    );
  return csvOf(ctx.clockify, feed, ctx.now());
};
export default handler;
