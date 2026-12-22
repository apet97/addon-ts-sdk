import { requiredEntryFields } from "@apet97/clockify115-sdk/timer";
import type { WebhookHandler } from "../generated/handlers.js";
import {
  database,
  described,
  pruneReports,
  readEntry,
  recordEntry,
} from "../lib/entries.js";

/** Record an entry as Clockify has it now, so that a repeated or late delivery changes nothing. */
const handler: WebhookHandler<"webhooks.changes"> = async (ctx) => {
  const { payload, workspaceId } = ctx;
  const db = database(ctx.db);
  const at = ctx.now();
  const entry = await readEntry(
    () => ctx.clockify.timeEntries.get({ timeEntryId: payload.id }),
    payload,
  );
  if (ctx.event === "TIME_ENTRY_DELETED") {
    // The entry was restored, or the read trails the deletion. Clockify sends a delivery with this answer again later.
    if (entry) return new Response(null, { status: 503 });
    await db.atomic([
      recordEntry(workspaceId, [], payload, { kind: "deleted", at }),
      pruneReports(workspaceId, at),
    ]);
    return;
  }
  const { workspaceSettings } = await ctx.clockify.workspaces.get();
  await db.atomic([
    recordEntry(
      workspaceId,
      requiredEntryFields(workspaceSettings),
      entry ?? described(payload),
      { kind: entry ? "reported" : "unread", at },
    ),
    pruneReports(workspaceId, at),
  ]);
};
export default handler;
