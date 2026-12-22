import type { DeliveryResult } from "@apet97/clockify-addon-sdk/define";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import type { JobHandler } from "../generated/handlers.js";
import {
  assertNever,
  configOf,
  database,
  openAlerts,
  type Alert,
} from "../lib/budgets.js";
import { alertMessage, SIGNING_SECRET } from "../lib/delivery.js";

const BATCH = 100;

function deliveryOf(result: DeliveryResult): Alert["delivery"] {
  switch (result.status) {
    case "delivered":
    case "refused":
      return result.status;
    case "waiting":
      return result.until === null ? "blocked" : "pending";
    case "unknown":
      return "uncertain";
    default:
      return assertNever(result);
  }
}

const handler: JobHandler<"jobs.deliver"> = async (ctx) => {
  const db = database(ctx.db);
  const { workspaceId } = ctx;
  const done = {
    pending: 0,
    blocked: 0,
    delivered: 0,
    refused: 0,
    uncertain: 0,
    unsent: 0,
  };
  let after = 0;
  for (;;) {
    const open = await openAlerts(db, workspaceId, after, BATCH);
    if (!open.length) return done;
    const { destination, saves } = await configOf(db, workspaceId);
    const secret = await ctx.secrets.get(SIGNING_SECRET);
    for (const alert of open) {
      after = alert.number;
      let { delivery, reason } = alert;
      if (destination && secret !== undefined) {
        const result = await ctx.deliver("alerts", {
          ...alertMessage(workspaceId, alert, destination, secret),
          // Saving the settings again sends an alert that the address refused.
          attempt: saves,
        });
        delivery = deliveryOf(result);
        reason = "reason" in result ? result.reason : null;
      } else if (delivery === "pending") {
        delivery = "unsent";
        reason = null;
      }
      await ctx.fencedAtomic([
        sql(
          "UPDATE alerts SET delivery = ?, reason = ? WHERE workspace_id = ? AND alert_id = ? AND delivery IN ('pending', 'blocked')",
          [delivery, reason, workspaceId, alert.id],
        ),
      ]);
      done[delivery]++;
    }
  }
};
export default handler;
