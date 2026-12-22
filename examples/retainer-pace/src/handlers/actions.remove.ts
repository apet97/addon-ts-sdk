import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { parseForm } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { ActionHandler } from "../generated/handlers.js";
import { targetFields } from "../lib/forms.js";
import { database } from "../lib/retainers.js";

const handler: ActionHandler<"actions.remove"> = async (ctx) => {
  const { target, id } = parseForm(targetFields, ctx.body);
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
  const count = removed?.length ?? 0;
  return {
    message: count
      ? "Removed the retainer. Reload the page to see the list."
      : "No retainer has this project or client.",
    removed: count,
  };
};
export default handler;
