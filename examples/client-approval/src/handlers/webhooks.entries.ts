import { sql, sqlText } from "@apet97/clockify-addon-sdk/stores/sql";
import { policy } from "@apet97/clockify115-sdk/behavior";
import type { WebhookHandler } from "../generated/handlers.js";
import { database, sync } from "../lib/reviews.js";

const MAX_RECHECKS = policy.addon.entryRechecks;

// Every event only starts a new check of the person's reviews against Clockify, so a late deletion changes nothing.
// An open review counts too: the changed entry can bring time for a client that has no link yet.
const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const rows = await database(ctx.db).run(
    sql(
      "SELECT request_id FROM reviews WHERE workspace_id = ? AND owner_id = ? AND phase IN ('open', 'decided', 'changed') GROUP BY request_id ORDER BY MAX(period_start) DESC, request_id LIMIT ?",
      [ctx.workspaceId, ctx.payload.userId, MAX_RECHECKS],
    ),
  );
  for (const row of rows)
    await sync(ctx, sqlText(row.request_id, "request_id"), "unlisted");
};
export default handler;
