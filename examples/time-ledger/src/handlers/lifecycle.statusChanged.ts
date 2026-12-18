import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import type { LifecycleHandler } from "../generated/handlers.js";
import { database } from "../lib/ledger.js";

const handler: LifecycleHandler<"lifecycle.statusChanged"> = async (ctx) => {
  await database(ctx.db).run(
    sql("UPDATE ledger_workspaces SET active = ? WHERE workspace_id = ?", [
      ctx.payload.status === "ACTIVE" ? 1 : 0,
      ctx.workspaceId,
    ]),
  );
};
export default handler;
