import { httpResponse } from "@apet97/clockify-addon-sdk/define";
import type { LinkHandler } from "../generated/handlers.js";
import { ownerHasAccess } from "../lib/access.js";
import { FEEDS, type FeedDefinition } from "../lib/feeds.js";
import { csvOf } from "../lib/rows.js";

const answer = (status: number, type: string, body: string) =>
  httpResponse({
    status,
    headers: { "content-type": `${type}; charset=utf-8` },
    body,
  });

/** Serve one export to its current address, with the access of the admin who made it. */
const handler: LinkHandler<"links.feed"> = async (ctx) => {
  const saved = await ctx.storage.get<FeedDefinition>(FEEDS, ctx.subject);
  if (!saved) return answer(404, "text/plain", "This export was removed.");
  const feed = saved.value;
  if (
    !(await ownerHasAccess(
      (request) => ctx.clockify.users.list(request),
      feed.owner,
    ))
  )
    return answer(
      403,
      "text/plain",
      "The admin who made this export is not an admin of the workspace now. Ask an admin to make it again.",
    );
  return answer(200, "text/csv", await csvOf(ctx.clockify, feed, ctx.now()));
};
export default handler;
