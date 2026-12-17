import { json } from "@apet97/clockify-addon-sdk/define";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import type { ActionHandler } from "../generated/handlers.js";
import { database } from "../lib/retainers.js";

const handler: ActionHandler<"actions.remove"> = async (ctx) => {
  const { target, id } = (ctx.body ?? {}) as Readonly<Record<string, unknown>>;
  if ((target !== "project" && target !== "client") || typeof id !== "string")
    return json({ error: "Choose the retainer to remove." }, 400);
  const key = [ctx.workspaceId, target, id];
  const [removed] = await database(ctx.db).atomic([
    sql(
      "DELETE FROM retainers WHERE workspace_id = ? AND target_kind = ? AND target_id = ? RETURNING target_id",
      key,
    ),
    sql(
      "DELETE FROM reconciliations WHERE workspace_id = ? AND target_kind = ? AND target_id = ?",
      key,
    ),
  ]);
  return { removed: removed.length };
};
export default handler;
