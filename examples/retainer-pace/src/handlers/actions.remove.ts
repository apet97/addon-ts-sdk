import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { parseForm } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { ActionHandler } from "../generated/handlers.js";
import { entered, targetFields } from "../lib/forms.js";
import { database, retainers } from "../lib/retainers.js";

const handler: ActionHandler<"actions.remove"> = async (ctx) => {
  const { target: kind, id } = parseForm(targetFields, ctx.body);
  const db = database(ctx.db);
  const saved = (await retainers(db, ctx.workspaceId)).map(
    ({ target }) => target,
  );
  const target = entered(
    saved.filter((one) => one.kind === kind),
    id,
  );
  if (!target)
    return { message: "No retainer has this project or client.", removed: 0 };
  const key = [ctx.workspaceId, kind, target.id];
  const [removed] = await db.atomic([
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
    message: `Removed the retainer of ${target.name}.`,
    removed: removed?.length ?? 0,
  };
};
export default handler;
