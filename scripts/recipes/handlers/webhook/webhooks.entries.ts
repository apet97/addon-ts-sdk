import { deliveredEntry } from "@apet97/clockify-addon-sdk/define";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import type { WebhookHandler } from "../generated/handlers.js";

const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  if (!ctx.db) throw new Error("The add-on needs its SQL store.");
  const { id } = ctx.payload;
  // The entry as Clockify has it now, or undefined when it is gone.
  const entry = await deliveredEntry(ctx.clockify, ctx);
  await ctx.db.run(
    entry
      ? sql(
          // An entry that still runs has no end. An entry that is back after an undo has the ID that it had before.
          "INSERT INTO seen_entries (workspace_id, entry_id, start_at, end_at) VALUES (?, ?, ?, ?) ON CONFLICT (workspace_id, entry_id) DO UPDATE SET start_at = excluded.start_at, end_at = excluded.end_at",
          [
            ctx.workspaceId,
            id,
            entry.timeInterval.start,
            entry.timeInterval.end ?? null,
          ],
        )
      : sql(
          "DELETE FROM seen_entries WHERE workspace_id = ? AND entry_id = ?",
          [ctx.workspaceId, id],
        ),
  );
};
export default handler;
