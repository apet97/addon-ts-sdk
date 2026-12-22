import { firstRow, sql } from "@apet97/clockify-addon-sdk/stores/sql";
import type { JobHandler } from "../generated/handlers.js";
import { database } from "../lib/ledger.js";
import { syncUser, userIds } from "../lib/sync.js";

/**
 * Rebuild the ledger one user at a time. The progress row records the users done so far,
 * and a resumed run skips them, so a stopped backfill continues where it ended. After a complete backfill, or when the
 * number of users changed, the next one starts with the first user.
 */
const handler: JobHandler<"jobs.backfill"> = async (ctx) => {
  const db = database(ctx.db);
  const users = await userIds(ctx.clockify);
  const progress = await firstRow(
    db,
    sql(
      "SELECT backfilled_users, backfill_total FROM ledger_workspaces WHERE workspace_id = ?",
      [ctx.workspaceId],
    ),
  );
  const done = Number(progress?.backfilled_users ?? 0);
  const total = Number(progress?.backfill_total ?? 0);
  const resumed = done < total && total === users.length ? done : 0;
  for (const [index, userId] of users.entries()) {
    if (index < resumed) continue;
    await syncUser(db, ctx.clockify, ctx.workspaceId, userId, ctx.fence);
    await db.run(
      sql(
        "UPDATE ledger_workspaces SET backfilled_users = ?, backfill_total = ? WHERE workspace_id = ?",
        [index + 1, users.length, ctx.workspaceId],
      ),
    );
  }
  return { users: users.length };
};
export default handler;
