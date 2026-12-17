import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import type { LifecycleHandler } from "../generated/handlers.js";
import { database } from "../lib/entries.js";

const handler: LifecycleHandler<"lifecycle.deleted"> = async (ctx) => {
  await database(ctx.db).atomic([
    sql("DELETE FROM audited_entries WHERE workspace_id = ?", [
      ctx.workspaceId,
    ]),
    sql("DELETE FROM entry_counts WHERE workspace_id = ?", [ctx.workspaceId]),
  ]);
};
export default handler;
