import type { WebhookHandler } from "../generated/handlers.js";
import { database, decidedRequests, sync } from "../lib/reviews.js";

const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const requests = await decidedRequests(
    database(ctx.db),
    ctx.workspaceId,
    ctx.payload.userId,
  );
  for (const requestId of requests) await sync(ctx, requestId, "unlisted");
};
export default handler;
