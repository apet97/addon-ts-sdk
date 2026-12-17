import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { requiredEntryFields } from "@apet97/clockify115-sdk/timer";
import type { WebhookHandler } from "../generated/handlers.js";
import { database, pruneReports, recordEntry } from "../lib/entries.js";

const handler: WebhookHandler<"webhooks.count"> = async (ctx) => {
  const { payload, workspaceId } = ctx;
  const { workspaceSettings } = await ctx.clockify.workspaces.get();
  const now = Date.now();
  await database(ctx.db).atomic([
    sql(
      "INSERT INTO entry_counts (workspace_id, user_id, received) VALUES (?, ?, 1) ON CONFLICT (workspace_id, user_id) DO UPDATE SET received = entry_counts.received + 1",
      [workspaceId, payload.userId],
    ),
    recordEntry(workspaceId, requiredEntryFields(workspaceSettings), payload, {
      kind: "reported",
      at: now,
    }),
    pruneReports(workspaceId, now),
  ]);
};
export default handler;
