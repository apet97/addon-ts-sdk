import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import type { LifecycleHandler } from "../generated/handlers.js";
import { database } from "../lib/retainers.js";

const handler: LifecycleHandler<"lifecycle.deleted"> = async (ctx) => {
  await database(ctx.db).atomic(
    ["retainers", "entries", "project_clients", "reconciliations"].map(
      (table) =>
        sql(`DELETE FROM ${table} WHERE workspace_id = ?`, [ctx.workspaceId]),
    ),
  );
};
export default handler;
