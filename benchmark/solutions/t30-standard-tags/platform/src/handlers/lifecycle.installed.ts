import type { LifecycleHandler } from "../generated/handlers.js";
import { ensureTags, STANDARD } from "../lib/tags.js";

const handler: LifecycleHandler<"lifecycle.installed"> = async (ctx) => {
  await ensureTags(ctx.workspaceId, ctx.clockify.tags as never, STANDARD);
};
export default handler;
