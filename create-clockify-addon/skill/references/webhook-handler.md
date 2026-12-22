# Add a webhook handler

Declare the subscription in `webhooks`. The generator adds `src/handlers/webhooks.<id>.ts`. The SDK checks the signature and the stored webhook token, decodes the payload of each declared event and calls the handler. See the [webhook fields](spec.md#webhook).

```json
{
  "webhooks": {
    "entries": {
      "events": [
        "NEW_TIME_ENTRY",
        "TIMER_STOPPED",
        "TIME_ENTRY_UPDATED",
        "TIME_ENTRY_SPLIT",
        "TIME_ENTRY_DELETED",
        "TIME_ENTRY_RESTORED"
      ],
      "uses": ["timeEntries.get", "timeEntries.listForUser"]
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

Treat each delivery as a notification that an entity changed. It can arrive late, twice or out of order. Pick the mode. With `reconcile`, the default, a delivery for an entity that the handler is still working on makes the SDK run the handler again with the first payload, at most 3 runs in all. So when the result depends on the order of the changes, read the entity again with an operation in `uses`, such as `timeEntries.get`, and keep what the read returns, not the payload. With `once`, identical payloads are one business event and the handler runs once for them.

The handler type is `WebhookHandler<"webhooks.<id>">`. Each operation in `uses` is on `ctx.clockify`, bound to the workspace.

- `workspaceId`: The workspace ID from the verified Clockify token.
- `addonId`: The add-on ID from the verified Clockify token.
- `publicOrigin`: The add-on's public base URL, which the manifest gives as `baseUrl`.
- `parentOrigin`: The exact Clockify origin that frames the add-on pages.
- `claims`: The claims of the verified Clockify token.
- `request`: The request: method, path, headers, query and body.
- `clockify`: The Clockify operations in `uses`, for this workspace. A component, a view and an action call with the viewer's token, and so with the viewer's rights. A webhook, a lifecycle hook, a job and a link page call with the installation token. Another operation throws `BridgeGuardError`.
- `settings`: The managed setting values. A field without a saved value has its declared value.
- `jobs`: Start this installation's declared jobs and read their subjects.
- `links`: Signed links to this installation's public link pages.
- `db`: The add-on's SQL database, or `undefined` with the memory store.
- `storage`: JSON storage confined to this installation. Uninstall deletes it.
- `outside`: The services in `outside` of the spec, by ID, such as `ctx.outside.mail.fetch("/search", init)`. A job sends them messages with `ctx.deliver`. There is no other way to call a host outside Clockify. The generated context types them with `WithOutside`; without a declaration there is nothing to call.
- `variables`: The operator's values of `variables` in the spec, by name, checked at startup. Never log a secret one.
- `secrets`: The secrets of this installation that a person types or the add-on makes, encrypted at rest. Keep a signing secret, a bot token or a private address here, not in a table or in `storage`. Uninstall deletes them. A value that the operator sets for every installation is a variable, not one of these.
- `now`: The time in milliseconds since the epoch, on the add-on's clock (the `now` given to `instantiate`): the real time in production, Clockify's time under `checkInvariants` and the local host. Read the time here, not from `Date.now()` or `new Date()`, so that tests run the handler at the dates they choose.
- `payload`: The delivery body, decoded for this event. A body that does not decode gets HTTP 400 before the handler runs.
- `event`: The event from the verified `clockify-webhook-event-type` header.

Call an operation with its parameters by name and without `workspaceId`, such as `ctx.clockify.timeEntries.get({ timeEntryId: ctx.payload.id })`. The new handler stub lists the parameters of each operation in `uses`. A PUT replaces the whole entity, so build the body from what you read: `timeEntries.update({ timeEntryId, body: timeEntryUpdate.body(entry, { description }) })`, with `timeEntryUpdate` from `@apet97/clockify115-sdk/updates`, keeps every field you do not change. Do not cast a request with `as never`: a cast hides a wrong parameter name until the call fails.

For time entries, read through `deliveredEntries(ctx.clockify, ctx)`. A handler for another record uses `currentRecord(() => ctx.clockify.projects.get({ projectId: id }))` with the `id` of the payload. The generated stub starts with the one that fits.

| What happens                                   | What the handler gets                                                                                                                                                         | What to do                                                                                                               |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| The record is gone when the handler reads it   | Clockify answers 400 `Time entry doesn't belong to Workspace`, rarely 404. Both helpers return `undefined`. Another failure is thrown, and Clockify sends the delivery again. | Remove what you keep for the ID.                                                                                         |
| A person splits an entry                       | One `TIME_ENTRY_SPLIT` with one ID. No event names the second entry.                                                                                                          | `deliveredEntries` returns both parts. It needs `timeEntries.listForUser` in `uses`, and `E_SPLIT_SECOND_ENTRY` says so. |
| A person edits or deletes many entries at once | One event for each entry, or none.                                                                                                                                            | Add a job with `every` that reads the entries again. The proposal names a webhook without one.                           |
| The handler reads right after a create         | Clockify can answer for a short time that the new record does not exist: 17 of about 6,600 reads in one import.                                                               | The same job finds the entry.                                                                                            |

The rows about splits and bulk edits describe the emulator and Clockify's event list. No live delivery of them is recorded, so check them in a developer workspace when the add-on depends on them.

```ts
import { deliveredEntries } from "@apet97/clockify-addon-sdk/define";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import type { WebhookHandler } from "../generated/handlers.js";

const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  if (!ctx.db) throw new Error("The add-on needs its SQL store.");
  // Each entry as Clockify has it now. For a split it is both parts, although the event names one.
  for (const { id, entry } of await deliveredEntries(ctx.clockify, ctx)) {
    const start = entry?.timeInterval.start;
    await ctx.db.run(
      start
        ? sql(
            "INSERT INTO seen_entries (workspace_id, entry_id, start_at, end_at) VALUES (?, ?, ?, ?) ON CONFLICT (workspace_id, entry_id) DO UPDATE SET start_at = excluded.start_at, end_at = excluded.end_at",
            [ctx.workspaceId, id, start, entry.timeInterval.end ?? null],
          )
        : sql(
            "DELETE FROM seen_entries WHERE workspace_id = ? AND entry_id = ?",
            [ctx.workspaceId, id],
          ),
    );
  }
};
export default handler;
```

Run `npm run regenerate`, write the handler, then `npm run verify`. The signed test sends each event example and expects success. `npm run studio` sends an example again with the same idempotency key, to show how the add-on handles a repeated delivery.
