import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { parseForm } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { ActionHandler } from "../generated/handlers.js";
import { alerts, database } from "../lib/budgets.js";
import { acknowledgeField, alertLabel } from "../lib/views.js";

const handler: ActionHandler<"actions.acknowledge"> = async (ctx) => {
  const db = database(ctx.db);
  // What the form offered, and the newest ones that another admin has acknowledged since.
  const offered = await alerts(db, ctx.workspaceId, { unacknowledged: true });
  for (const alert of await alerts(db, ctx.workspaceId))
    if (alert.acknowledgedAt !== null) offered.push(alert);
  if (!offered.length)
    return { message: "There are no alerts to acknowledge.", acknowledged: 0 };
  const chosen = new Set(
    parseForm([acknowledgeField(offered)], ctx.body).alerts,
  );
  const now = ctx.now();
  const changed = await db.atomic(
    offered
      .filter((alert) => chosen.has(alertLabel(alert)))
      .map(({ id }) =>
        sql(
          "UPDATE alerts SET acknowledged_at = ? WHERE workspace_id = ? AND alert_id = ? AND acknowledged_at IS NULL RETURNING alert_id",
          [now, ctx.workspaceId, id],
        ),
      ),
  );
  const acknowledged = changed.flat().length;
  return {
    message: `Acknowledged ${acknowledged} alert${acknowledged === 1 ? "" : "s"}.`,
    acknowledged,
  };
};
export default handler;
