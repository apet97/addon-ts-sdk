import type { WebhookHandler } from "../generated/handlers.js";
import { makePlan } from "../lib/plan.js";

/**
 * Something about time off changed. What the event says can be old by now, so the add-on reads the present state and
 * takes back each waiting reminder of a person who is off. No event tells about a holiday or a profile: the tab and
 * each run of the job read them again.
 */
const handler: WebhookHandler<"webhooks.timeOff"> = async (ctx) => {
  await makePlan(ctx, 0);
};
export default handler;
