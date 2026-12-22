import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { requiredEntryFields } from "@apet97/clockify115-sdk/timer";
import type { WebhookHandler } from "../generated/handlers.js";
import {
  database,
  pruneReports,
  readEntry,
  recordEntry,
} from "../lib/entries.js";

/** Identify a delivery by its event and body: Clockify sends a repeat with the same body and a new idempotency key. */
async function fingerprint(event: string, payload: unknown): Promise<string> {
  const body = new TextEncoder().encode(event + JSON.stringify(payload));
  const digest = await crypto.subtle.digest("SHA-256", body);
  return Buffer.from(digest).toString("hex");
}

/**
 * Count the change and record the entry as Clockify has it now. A delivery is a repeat only when it equals the last one
 * of its entry: an entry that is changed back sends a body that Clockify sent before.
 */
const handler: WebhookHandler<"webhooks.count"> = async (ctx) => {
  const { payload, workspaceId } = ctx;
  // A reading is as old as its request, so take the time before the read.
  const at = ctx.now();
  const { workspaceSettings } = await ctx.clockify.workspaces.get();
  const entry = await readEntry(
    () => ctx.clockify.timeEntries.get({ timeEntryId: payload.id }),
    payload,
  );
  const change = await fingerprint(ctx.event, payload);
  await database(ctx.db).atomic([
    sql(
      "INSERT INTO entry_counts (workspace_id, user_id, received) SELECT ?, ?, 1 WHERE NOT EXISTS (SELECT 1 FROM audited_entries WHERE workspace_id = ? AND entry_id = ? AND last_change = ?) ON CONFLICT (workspace_id, user_id) DO UPDATE SET received = entry_counts.received + 1",
      [workspaceId, payload.userId, workspaceId, payload.id, change],
    ),
    recordEntry(
      workspaceId,
      requiredEntryFields(workspaceSettings),
      entry ?? payload,
      { kind: entry ? "reported" : "unread", at },
    ),
    sql(
      "UPDATE audited_entries SET last_change = ? WHERE workspace_id = ? AND entry_id = ?",
      [change, workspaceId, payload.id],
    ),
    pruneReports(workspaceId, at),
  ]);
};
export default handler;
