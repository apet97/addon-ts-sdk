import { sql, sqlText } from "@apet97/clockify-addon-sdk/stores/sql";
import { policy } from "@apet97/clockify115-sdk/behavior";
import type { WebhookHandler } from "../generated/handlers.js";
import { findAll } from "../lib/requests.js";
import { database, FOLLOWED, sync } from "../lib/reviews.js";

const MAX_RECHECKS = policy.addon.entryRechecks;

// Every event only starts a new check of the person's requests against Clockify, so a late deletion changes nothing. A
// request with a decision is read again for every entry of its owner: an entry can also leave the period. One without a
// decision is read only for an entry in its period, which can bring time for a client that has no link yet. Its links
// read the entries again when they open.
const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const start = Date.parse(ctx.payload.timeInterval.start);
  const rows = await database(ctx.db).run(
    sql(
      `SELECT request_id FROM reviews WHERE workspace_id = ? AND owner_id = ? AND ${FOLLOWED} AND (phase IN ('decided', 'changed') OR (period_start <= ? AND period_end >= ?)) GROUP BY request_id ORDER BY MAX(period_start) DESC, request_id LIMIT ?`,
      [ctx.workspaceId, ctx.payload.userId, start, start, MAX_RECHECKS],
    ),
  );
  if (!rows.length) return;
  const ids = rows.map((row) => sqlText(row.request_id, "request_id"));
  const found = await findAll(ctx.clockify, ids, "PENDING");
  for (const id of ids) await sync(ctx, id, "unlisted", found(id));
};
export default handler;
