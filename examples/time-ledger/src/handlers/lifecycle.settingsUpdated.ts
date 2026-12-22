import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import type { LifecycleHandler } from "../generated/handlers.js";
import { database } from "../lib/ledger.js";

/** Keep the minimum. The next page view leaves out the entries that are shorter. */
const handler: LifecycleHandler<"lifecycle.settingsUpdated"> = async (ctx) => {
  await database(ctx.db).run(
    sql(
      "UPDATE ledger_workspaces SET minimum_minutes = ? WHERE workspace_id = ?",
      [ctx.settings.minimumMinutes, ctx.workspaceId],
    ),
  );
};
export default handler;
