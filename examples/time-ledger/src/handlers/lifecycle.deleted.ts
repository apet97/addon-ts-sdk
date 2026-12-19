import type { LifecycleHandler } from "../generated/handlers.js";
import { database, forget } from "../lib/ledger.js";

/** Removal deletes every row the add-on stored for the workspace. */
const handler: LifecycleHandler<"lifecycle.deleted"> = async (ctx) => {
  await forget(database(ctx.db), ctx.workspaceId);
};
export default handler;
