import { forEachRecord } from "@apet97/clockify-addon-sdk/define";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import type { JobHandler } from "../generated/handlers.js";
import { database } from "../lib/ledger.js";
import { syncUser, userIds } from "../lib/sync.js";

/**
 * Rebuild the ledger one user at a time. A table names the users that are done, and a resumed run skips them, so a
 * stopped backfill continues with everyone it did not finish. A complete backfill empties the table, so the next one
 * covers everyone again.
 */
const handler: JobHandler<"jobs.backfill"> = async (ctx) => {
  const db = database(ctx.db);
  const users = await userIds(ctx.clockify);
  const rows = await db.run(
    sql("SELECT user_id FROM ledger_backfilled WHERE workspace_id = ?", [
      ctx.workspaceId,
    ]),
  );
  const done = new Set(rows.map((row) => String(row.user_id)));
  await forEachRecord(users, async (userId) => {
    if (done.has(userId)) return;
    await syncUser(db, ctx.clockify, ctx.workspaceId, userId, ctx.fence);
    // An uninstall can come after the fence, so write only while the workspace has its row.
    await db.run(
      sql(
        "INSERT INTO ledger_backfilled (workspace_id, user_id) SELECT workspace_id, ? FROM ledger_workspaces WHERE workspace_id = ? ON CONFLICT (workspace_id, user_id) DO NOTHING",
        [userId, ctx.workspaceId],
      ),
    );
  });
  await db.run(
    sql("DELETE FROM ledger_backfilled WHERE workspace_id = ?", [
      ctx.workspaceId,
    ]),
  );
  return { users: users.length };
};
export default handler;
