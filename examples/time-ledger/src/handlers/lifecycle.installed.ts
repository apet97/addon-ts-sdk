import type { LifecycleHandler } from "../generated/handlers.js";
import { database, open } from "../lib/ledger.js";

const handler: LifecycleHandler<"lifecycle.installed"> = async (ctx) => {
  const workspace = await ctx.clockify.workspaces.get();
  await open(
    database(ctx.db),
    ctx.workspaceId,
    workspace.name ?? "",
    ctx.settings.minimumMinutes,
  );
};
export default handler;
