import type { LifecycleHandler } from "../generated/handlers.js";
import { database, open } from "../lib/ledger.js";

const handler: LifecycleHandler<"lifecycle.installed"> = async (ctx) => {
  await open(database(ctx.db), ctx.workspaceId, ctx.settings.minimumMinutes);
};
export default handler;
