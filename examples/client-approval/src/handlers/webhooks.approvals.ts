import type { WebhookHandler } from "../generated/handlers.js";
import { sync, type EndState } from "../lib/reviews.js";

const ENDS = [
  "APPROVED",
  "REJECTED",
  "WITHDRAWN_SUBMISSION",
  "WITHDRAWN_APPROVAL",
] as const satisfies readonly EndState[];

const handler: WebhookHandler<"webhooks.approvals"> = async (ctx) => {
  const { id, status } = ctx.payload;
  await sync(ctx, id, ENDS.find((end) => end === status.state) ?? "unlisted");
};
export default handler;
