import type { WebhookHandler } from "../generated/handlers.js";
import { entryChanged } from "../lib/jobs.js";
import { periodOf } from "../lib/periods.js";

/**
 * A new, changed, deleted or restored entry: check the period it starts in. The check reads the period from Clockify,
 * so a late deletion changes nothing. The hourly check catches the rest.
 */
const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const { userId, timeInterval } = ctx.payload;
  const at = Date.parse(timeInterval.start);
  if (!userId || Number.isNaN(at)) return;
  await entryChanged(ctx, periodOf(at), userId);
};
export default handler;
