import type { JobHandler } from "../generated/handlers.js";
import { database } from "../lib/ledger.js";
import { syncUser, userIds } from "../lib/sync.js";

/** Each hour, compare every user's ledger rows with their entries in Clockify, to recover missed or reordered webhooks. */
const handler: JobHandler<"jobs.reconcile"> = async (ctx) => {
  const db = database(ctx.db);
  let entries = 0;
  for (const userId of await userIds(ctx.clockify))
    entries += await syncUser(
      db,
      ctx.clockify,
      ctx.workspaceId,
      userId,
      ctx.fence,
    );
  return { entries };
};
export default handler;
