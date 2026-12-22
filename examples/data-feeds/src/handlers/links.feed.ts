import { httpResponse } from "@apet97/clockify-addon-sdk/define";
import type { LinkHandler } from "../generated/handlers.js";
import { ownerHasAccess } from "../lib/access.js";
import { FEEDS, queryOf, type FeedDefinition } from "../lib/feeds.js";
import { measureReport } from "../lib/measure.js";
import { serialize, type Format } from "../lib/serialize.js";

const refuse = (status: number, message: string) =>
  httpResponse({
    status,
    headers: { "content-type": "text/plain; charset=utf-8" },
    body: message,
  });

/** Serve one feed to its current URL, with the access of the admin who defined it. */
const handler: LinkHandler<"links.feed"> = async (ctx) => {
  const saved = await ctx.storage.get<FeedDefinition>(FEEDS, ctx.subject);
  if (!saved) return refuse(404, "This feed was removed.");
  const feed = saved.value;
  const asked = ctx.request.query?.get("format") ?? feed.format;
  if (asked !== "json" && asked !== "csv")
    return refuse(400, "Use format=json or format=csv.");
  if (
    !(await ownerHasAccess(
      (request) => ctx.clockify.users.list(request),
      feed.owner,
    ))
  )
    return refuse(
      403,
      "The admin who defined this feed is no longer an admin of the workspace. Ask an admin to define it again.",
    );
  const table = await measureReport(queryOf(feed, ctx.now()), (request) =>
    ctx.clockify.reports.summary(request),
  );
  const { contentType, body } = serialize(table, asked as Format, {
    id: feed.id,
    name: feed.name,
  });
  return httpResponse({
    status: 200,
    headers: { "content-type": contentType },
    body,
  });
};
export default handler;
