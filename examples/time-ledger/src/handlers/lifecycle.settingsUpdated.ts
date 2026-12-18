import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import type { LifecycleHandler } from "../generated/handlers.js";
import { database } from "../lib/ledger.js";

/** Keep the minimum for the next reconcile. Existing rows change on their next webhook or reconcile. */
const handler: LifecycleHandler<"lifecycle.settingsUpdated"> = async (ctx) => {
  await database(ctx.db).run(
    sql(
      "UPDATE ledger_workspaces SET minimum_minutes = ? WHERE workspace_id = ?",
      [ctx.settings.minimumMinutes, ctx.workspaceId],
    ),
  );
};
export default handler;
