import type { ActionHandler } from "../generated/handlers.js";
import { database, renew } from "../lib/reviews.js";

const handler: ActionHandler<"actions.renew"> = async (ctx) => {
  const renewed = await renew(
    database(ctx.db),
    ctx.workspaceId,
    ctx.now(),
    ctx.userId,
  );
  return {
    message: !renewed
      ? "No link needs a renewal."
      : renewed === 1
        ? "Made 1 new link. Copy it from the page."
        : `Made ${renewed} new links. Copy them from the page.`,
  };
};
export default handler;
