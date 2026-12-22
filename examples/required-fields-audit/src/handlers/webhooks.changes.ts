import { currentRecord } from "@apet97/clockify-addon-sdk/define";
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
  const deletion = ctx.event === "TIME_ENTRY_DELETED";
  const get = () => ctx.clockify.timeEntries.get({ timeEntryId: payload.id });
  const entry = await readEntry(
    deletion ? () => currentRecord(ctx, get) : get,
    payload,
  );
  // A deletion whose entry Clockify still returns was undone: record the entry as it is now.
  if (deletion && !entry) {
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
