import type { WebhookHandler } from "../generated/handlers.js";
import { END_STATES, sync } from "../lib/reviews.js";

const handler: WebhookHandler<"webhooks.approvals"> = async (ctx) => {
  const { id, status } = ctx.payload;
  await sync(
    ctx,
    id,
    END_STATES.find((end) => end === status.state) ?? "unlisted",
  );
};
export default handler;
