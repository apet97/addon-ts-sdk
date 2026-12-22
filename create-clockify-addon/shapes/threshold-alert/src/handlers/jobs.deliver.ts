import type { JobHandler } from "../generated/handlers.js";
import { alerts, database, send, settle } from "../lib/alerts.js";
import { configOf } from "../lib/config.js";

const BATCH = 100;
const MAX_BATCHES = 10;
const DELIVERY = {
  created: "delivered",
  refused: "refused",
  "possibly-committed": "uncertain",
} as const;

/** Send each alert that waits. The row ledger of the job keeps an alert that may have arrived from being sent again. */
const handler: JobHandler<"jobs.deliver"> = async (ctx) => {
  const db = database(ctx.db);
  const { workspaceId } = ctx;
  let handled = 0;
  for (let batch = 0; batch < MAX_BATCHES; batch++) {
    const due = await alerts(db, workspaceId, { pending: true, limit: BATCH });
    if (!due.length) break;
    const url = (await configOf(ctx.storage))?.destination;
    for (const alert of due) {
      const row = url
        ? await ctx.processRow({
            rowKey: alert.id,
            marker: alert.id,
            send: () =>
              send(
                ctx.outside.alerts,
                url,
                ctx.outside.alerts.variables.ALERT_SIGNING_SECRET,
                alert,
              ),
          })
        : undefined;
      await ctx.fencedAtomic([
        settle(
          workspaceId,
          alert.id,
          row ? DELIVERY[row.status] : "unsent",
          row && row.status !== "created" ? row.reason : null,
        ),
      ]);
      handled++;
    }
  }
  return { handled };
};
export default handler;
