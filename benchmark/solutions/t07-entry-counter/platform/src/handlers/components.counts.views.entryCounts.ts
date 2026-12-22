import type { ViewHandler } from "../generated/handlers.js";
import { countsByUser, database } from "../lib/counts.js";

const handler: ViewHandler<"components.counts.views.entryCounts"> = async (
  ctx,
) => ({ counts: await countsByUser(database(ctx.db), ctx.workspaceId) });
export default handler;
