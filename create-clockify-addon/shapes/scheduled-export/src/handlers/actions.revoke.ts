import { parseForm } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { ActionHandler } from "../generated/handlers.js";
import { FEEDS } from "../lib/feeds.js";
import { feedFields } from "../lib/forms.js";

/** Stop the address of an export and remove its definition. */
const handler: ActionHandler<"actions.revoke"> = async (ctx) => {
  const { feed } = parseForm(feedFields, ctx.body);
  const revoked = await ctx.links.revoke("feed", { subject: feed });
  const removed = await ctx.storage.delete(FEEDS, feed);
  return {
    message:
      revoked || removed
        ? "The export is removed. Its address no longer works."
        : "This export is not there any more.",
    revoked: revoked || removed,
  };
};
export default handler;
