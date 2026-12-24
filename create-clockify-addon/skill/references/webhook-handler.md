# Add a webhook handler

Use a webhook to act when data changes in Clockify. Declare it in `webhooks`, then run `npm run regenerate`. The generator adds `src/handlers/webhooks.<id>.ts`. The SDK checks the signature and the stored webhook token, decodes the payload and calls the handler. See the [webhook fields](spec.md#webhook).

```json
{
  "webhooks": {
    "entries": {
      "events": [
        "NEW_TIME_ENTRY",
        "TIMER_STOPPED",
        "TIME_ENTRY_UPDATED",
        "TIME_ENTRY_DELETED"
      ],
      "uses": ["timeEntries.get"]
    }
  },
  "migrations": [
    {
      "version": 1,
      "statements": [
        "CREATE TABLE seen_entries (workspace_id TEXT NOT NULL, entry_id TEXT NOT NULL, start_at TEXT NOT NULL, end_at TEXT, PRIMARY KEY (workspace_id, entry_id))"
      ]
    }
  ]
}
```

```ts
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
```

## Rules

- **A delivery only says that a record changed.** It can arrive late, twice or out of order. Read the record again with an operation in `uses`, such as `timeEntries.get`, and keep what the read returns, not the payload. Read it on a deletion too: a person can restore an entry or an expense before an old deletion arrives.
- For a time entry, read with `deliveredEntry(ctx.clockify, ctx)`. For another record, use `currentRecord(ctx, () => ctx.clockify.projects.get({ projectId: id }))` with the `id` of the payload. The generated stub starts with the one that fits.
- **Receive each event that reports the change.** A stopped timer sends `TIMER_STOPPED`, not `NEW_TIME_ENTRY`. An add-on with `migrations` keeps what it learned about a record, so it needs each event that changes, removes or restores the record. The generator names the missing events (`E_WEBHOOK_EVENTS`). To leave one out on purpose, give the reason in `without`. The proposal shows it to the reviewer.
- **Leave `mode` out** unless the work must not run twice and each event can happen only once for a record, such as `NEW_TAG` or `NEW_PROJECT`. `once` drops a delivery whose body was handled before. An entry that goes from 1 h to 2 h and back, or that is deleted, restored and deleted, sends an old body for a new change. The generator refuses `once` for such events (`E_WEBHOOK_MODE`).
- Call an operation with named parameters and without `workspaceId`: `ctx.clockify.timeEntries.get({ timeEntryId: ctx.payload.id })`. The new handler stub lists the parameters. Do not cast a request with `as never`: a cast hides a wrong name until the call fails.
- A PUT replaces the whole record. Build the body from what you read: `timeEntries.update({ timeEntryId, body: timeEntryUpdate.body(entry, { description }) })`, with `timeEntryUpdate` from `@apet97/clockify115-sdk/updates`. What a body leaves out can be lost, and the answer is still 200: without `end`, a finished entry becomes a running timer, and `tasks.update` without `assigneeIds` and `userGroupIds` removes the assignees of the task.
- The entry that you read has `tagIds` and `taskId`, and no `tags` and no `task`: compare IDs. To find a tag by its name, read `listAll(ctx.clockify.tags.list)`. It has `projectId` and `userId`, and no `project` and no `user`. The payload of a time entry has `tags` and `task`, but no `tagIds` and no `taskId`. Only `TIME_ENTRY_SPLIT` has both.

Deliveries about one record never run side by side: a delivery that finds its record busy waits in storage. With `reconcile`, the default mode, only the last waiting delivery of an event runs. Its payload can be old, because Clockify sends a refused delivery again later.

## What can happen to a record

| What happens | What the handler gets | What to do |
| --- | --- | --- |
| The record is gone at the read | Clockify answers 400 `Time entry doesn't belong to Workspace`, or 404. Both helpers return `undefined`. They throw another failure, and Clockify sends the delivery again. | Remove what you keep for the ID. |
| A new record is not readable yet | Clockify can give the same answers right after a create: 17 of about 6,600 reads in one import. Both helpers read again after a pause, for up to 4 seconds. For an event that reports a new record they then throw, so Clockify sends it again. When a later attempt does not find the record either, somebody deleted it, and they return `undefined`. | Do not catch the error: the record would be lost. |
| A person splits an entry | `TIME_ENTRY_UPDATED` for the first part, which keeps the ID, and `NEW_TIME_ENTRY` for the second. `TIME_ENTRY_SPLIT` names the first part again. | Follow `NEW_TIME_ENTRY` and `TIME_ENTRY_UPDATED`. `TIME_ENTRY_SPLIT` is not necessary. |
| A person splits a running timer | The same three events and no `TIMER_STOPPED`. `NEW_TIME_ENTRY` names the part that still runs. | Follow `TIME_ENTRY_UPDATED` too. Expect an entry without an end. |
| A person undoes a deletion | `TIME_ENTRY_RESTORED` and `NEW_TIME_ENTRY`, both with the old ID. The delivery of the deletion can arrive after them. | Store by ID. Do not count events. Do not remove a record because of the event name. |
| A person edits or deletes many entries at once | One event for each entry, or none. | Add a job with `every` that reads the entries again. The proposal names an add-on without one. |
| A delivery fails after a write | The same delivery again, so a write such as `expenses.create` happens twice. | Insert a row with a unique key (`ON CONFLICT DO NOTHING`), which also covers two deliveries at the same time. Start a job. There, send a new record with `ctx.processRow` and a change with `writeOnce` (`background-job.md`). `npm run verify` rejects such a write in the handler (`E_BARE_WRITE`). |
| A person adds, changes or deletes a holiday | Nothing. Clockify has no event for holidays. | Read the holidays when you need them, or again in a job with `every`. |

The rows about splits and undo are measured in a developer workspace. The row about bulk edits is not: check it there when the add-on depends on it.

The handler type is `WebhookHandler<"webhooks.<id>">`. `ctx` has `workspaceId`, `addonId`, `publicOrigin`, `parentOrigin`, `claims`, `request`, `clockify`, `settings`, `jobs`, `links`, `db`, `storage`, `outside`, `variables`, `secrets`, `now`, `payload`, `event`, `receivedAt`. `context.md` says what each of them is.

Run `npm run verify`. The signed test sends each event example and expects success. `npm run studio` sends an example again, with a new idempotency key as Clockify does: the key names an attempt, not an event.
