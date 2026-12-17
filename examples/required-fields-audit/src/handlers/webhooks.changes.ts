import { requiredEntryFields } from "@apet97/clockify115-sdk/timer";
import type { WebhookHandler } from "../generated/handlers.js";
import { database, pruneReports, recordEntry } from "../lib/entries.js";

const handler: WebhookHandler<"webhooks.changes"> = async (ctx) => {
  const now = Date.now();
  const deleted = ctx.event === "TIME_ENTRY_DELETED";
  const required = deleted
    ? []
    : requiredEntryFields(
        (await ctx.clockify.workspaces.get()).workspaceSettings,
      );
  await database(ctx.db).atomic([
    recordEntry(ctx.workspaceId, required, ctx.payload, {
      kind: deleted ? "deleted" : "reported",
      at: now,
    }),
    pruneReports(ctx.workspaceId, now),
  ]);
};
export default handler;
