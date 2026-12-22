import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import type { WebhookHandler } from "../generated/handlers.js";
import { database, store } from "../lib/entries.js";

/** Wrong on purpose: it takes the payload for the entry as it is now, also when the delivery is late. */
const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const db = database(ctx.db);
  if (ctx.event === "TIME_ENTRY_DELETED")
    await db.run(
      sql("DELETE FROM entries WHERE workspace_id = ? AND id = ?", [
        ctx.workspaceId,
        ctx.payload.id,
      ]),
    );
  else await store(db, ctx.workspaceId, ctx.payload);
};
export default handler;
