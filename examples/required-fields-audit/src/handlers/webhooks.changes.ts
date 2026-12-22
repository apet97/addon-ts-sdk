import { requiredEntryFields } from "@apet97/clockify115-sdk/timer";
import type { WebhookHandler } from "../generated/handlers.js";
import {
  database,
  pruneReports,
  readEntry,
  recordEntry,
  reportedEntry,
} from "../lib/entries.js";

/** Record an entry as Clockify has it now, so that a repeated or late delivery changes nothing. */
const handler: WebhookHandler<"webhooks.changes"> = async (ctx) => {
  const { payload, workspaceId } = ctx;
  const db = database(ctx.db);
  const at = ctx.now();
  if (ctx.event === "TIME_ENTRY_DELETED") {
    await db.atomic([
      recordEntry(workspaceId, [], payload, { kind: "deleted", at }),
      pruneReports(workspaceId, at),
    ]);
    return;
  }
  const { workspaceSettings } = await ctx.clockify.workspaces.get();
  const entry = await readEntry(
    () => ctx.clockify.timeEntries.get({ timeEntryId: payload.id }),
    payload,
  );
  await db.atomic([
    recordEntry(
      workspaceId,
      requiredEntryFields(workspaceSettings),
      entry ?? reportedEntry(payload),
      { kind: entry ? "reported" : "unread", at },
    ),
    pruneReports(workspaceId, at),
  ]);
};
export default handler;
