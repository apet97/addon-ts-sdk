# Add a webhook handler

Declare the subscription in `webhooks`. The generator adds `src/handlers/webhooks.<id>.ts`. The SDK checks the signature and the stored webhook token, decodes the payload of each declared event and calls the handler. See the [webhook fields](spec.md#webhook).

```json
{
  "webhooks": {
    "entries": {
      "events": ["NEW_TIME_ENTRY", "TIME_ENTRY_UPDATED"],
      "uses": ["timeEntries.get"]
    }
  }
}
```

Treat each delivery as a notification that an entity changed. It can arrive late, twice or out of order. Pick the mode. Deliveries about one record, such as a time entry, never run side by side: a delivery that finds its record busy waits in the add-on's storage, and its own handler runs after the current one. With `reconcile`, the default, only the last waiting delivery of an event to arrive runs, with its payload. That payload can be old, because Clockify sends a refused delivery again later. So read the entity again with an operation in `uses`, such as `timeEntries.get`, and keep what the read returns, not the payload. Read it on a deletion too: a person can restore an entry or an expense before an old deletion arrives. The deletion is right only when Clockify answers that it does not have the record: `classifyClockifyError(error)?.code === "not_found"`, with `classifyClockifyError` from `@apet97/clockify115-sdk/errors`. Let every other refusal, such as 401, 403 or 429, fail the delivery, so that Clockify sends it again. The offline Clockify answers 501 to the read of a deleted record, because no recording shows it for an add-on: accept that status only for a deletion. With `once`, identical payloads are one business event and the handler runs once for them.

The handler type is `WebhookHandler<"webhooks.<id>">`. Each operation in `uses` is on `ctx.clockify`, bound to the workspace.

- `workspaceId`: The workspace ID from the verified Clockify token.
- `addonId`: The add-on ID from the verified Clockify token.
- `publicOrigin`: The add-on's public base URL, which the manifest gives as `baseUrl`.
- `parentOrigin`: The exact Clockify origin that frames the add-on pages.
- `claims`: The claims of the verified Clockify token.
- `request`: The request: method, path, headers, query and body.
- `clockify`: The Clockify operations in `uses`, for this workspace. A component calls with the viewer's token, other handlers with the installation token. Another operation throws `BridgeGuardError`.
- `settings`: The managed setting values. A field without a saved value has its declared value.
- `jobs`: Start this installation's declared jobs and read their subjects.
- `links`: Signed links to this installation's public link pages.
- `db`: The add-on's SQL database, or `undefined` with the memory store.
- `storage`: JSON storage confined to this installation. Uninstall deletes it.
- `now`: The time in milliseconds since the epoch, on the add-on's clock (the `now` given to `instantiate`): the real time in production, Clockify's time under `checkInvariants` and the local host. Read the time here, not from `Date.now()` or `new Date()`, so that tests run the handler at the dates they choose. A reading of Clockify is as old as its request: to compare which state is newer, take the time before the read.
- `payload`: The delivery body, decoded for this event. A body that does not decode gets HTTP 400 before the handler runs.
- `event`: The event from the verified `clockify-webhook-event-type` header.

Call an operation with its parameters by name and without `workspaceId`, such as `ctx.clockify.timeEntries.get({ timeEntryId: ctx.payload.id })`. The new handler stub lists the parameters of each operation in `uses`. A PUT replaces the whole entity, so build the body from what you read: `timeEntries.update({ timeEntryId, body: timeEntryUpdate.body(entry, { description }) })`, with `timeEntryUpdate` from `@apet97/clockify115-sdk/updates`, keeps every field you do not change. Do not cast a request with `as never`: a cast hides a wrong parameter name until the call fails.

From the required-fields-audit example, `src/handlers/webhooks.changes.ts`:

```ts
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
```

Run `npm run regenerate`, write the handler, then `npm run verify`. The signed test sends each event example and expects success. `npm run studio` sends an example again with the same idempotency key, to show how the add-on handles a repeated delivery.
