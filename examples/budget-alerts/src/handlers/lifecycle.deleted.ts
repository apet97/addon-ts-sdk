import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import type { LifecycleHandler } from "../generated/handlers.js";
import { database } from "../lib/budgets.js";

const handler: LifecycleHandler<"lifecycle.deleted"> = async (ctx) => {
  await database(ctx.db).atomic(
    ["config", "budgets", "late_changes", "thresholds", "alerts"].map((table) =>
      sql(`DELETE FROM ${table} WHERE workspace_id = ?`, [ctx.workspaceId]),
    ),
  );
};
export default handler;
