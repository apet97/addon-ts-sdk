import { requiredEntryFields } from "@apet97/clockify115-sdk/timer";
import type { WebhookHandler } from "../generated/handlers.js";
import {
  database,
  pruneReports,
  readEntry,
  recordEntry,
} from "../lib/entries.js";

/** Record an entry as Clockify has it now, so that a repeated or late delivery changes nothing. */
const handler: WebhookHandler<"webhooks.changes"> = async (ctx) => {
  const { payload, workspaceId } = ctx;
  const db = database(ctx.db);
  const at = ctx.now();
  const deletion = ctx.event === "TIME_ENTRY_DELETED";
  const { workspaceSettings } = await ctx.clockify.workspaces.get();
  // A person can restore the entry before an old deletion arrives, so a deletion reads the entry too.
  const entry = await readEntry(
    () => ctx.clockify.timeEntries.get({ timeEntryId: payload.id }),
    payload,
    deletion,
  );
  const unread = deletion ? "deleted" : "unread";
  await db.atomic([
    recordEntry(
      workspaceId,
      requiredEntryFields(workspaceSettings),
      entry ?? payload,
      { kind: entry ? "reported" : unread, at },
    ),
    pruneReports(workspaceId, at),
  ]);
};
export default handler;
