import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import type { JobHandler } from "../generated/handlers.js";
import { alerts, configOf, database } from "../lib/budgets.js";
import { send } from "../lib/delivery.js";

const BATCH = 100;
const MAX_ALERTS = 1000;
const DELIVERY = {
  created: "delivered",
  refused: "refused",
  "possibly-committed": "uncertain",
} as const;

const handler: JobHandler<"jobs.deliver"> = async (ctx) => {
  const db = database(ctx.db);
  const { workspaceId } = ctx;
  const done = { delivered: 0, refused: 0, uncertain: 0, unsent: 0 };
  let handled = 0;
  while (handled < MAX_ALERTS) {
    const due = await alerts(db, workspaceId, { pending: true, limit: BATCH });
    if (!due.length) break;
    const { destination, secret } = await configOf(db, workspaceId);
    for (const alert of due) {
      const row =
        destination && secret
          ? await ctx.processRow({
              rowKey: alert.id,
              marker: alert.id,
              send: () =>
                send(
                  ctx.outside.alerts,
                  workspaceId,
                  alert,
                  destination,
                  secret,
                ),
            })
          : undefined;
      const delivery = row ? DELIVERY[row.status] : "unsent";
      await ctx.fencedAtomic([
        sql(
          "UPDATE alerts SET delivery = ?, reason = ? WHERE workspace_id = ? AND alert_id = ? AND delivery = 'pending'",
          [
            delivery,
            row && row.status !== "created" ? row.reason : null,
            workspaceId,
            alert.id,
          ],
        ),
      ]);
      done[delivery]++;
      handled++;
    }
  }
  return done;
};
export default handler;
