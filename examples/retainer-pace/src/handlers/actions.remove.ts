import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import type { ActionHandler } from "../generated/handlers.js";
import { submitted, targetFields } from "../lib/forms.js";
import { database } from "../lib/retainers.js";

const handler: ActionHandler<"actions.remove"> = async (ctx) => {
  const form = submitted(targetFields, ctx.body);
  if (!form.ok) return form.answer;
  const key = [ctx.workspaceId, form.values.target, form.values.id];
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
  return {
    message: removed.length
      ? "Removed the retainer. Reload the page to see the list."
      : "No retainer has this project or client.",
    removed: removed.length,
  };
};
export default handler;
