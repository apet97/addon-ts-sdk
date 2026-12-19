import type { LifecycleHandler } from "../generated/handlers.js";
import { ensureTags, extraTags, STANDARD } from "../lib/tags.js";

const handler: LifecycleHandler<"lifecycle.settingsUpdated"> = async (ctx) => {
  await ensureTags(ctx.workspaceId, ctx.clockify.tags as never, [
    ...STANDARD,
    ...extraTags(ctx.settings["extra-tags"]),
  ]);
};
export default handler;
