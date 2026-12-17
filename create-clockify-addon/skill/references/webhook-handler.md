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

Pick the mode. With `reconcile`, the default, the handler reads the current state of the entity, because a delivery can arrive late, twice or out of order. With `once`, identical payloads are one business event and the handler runs once for them.

The handler type is `WebhookHandler<"webhooks.<id>">`. Each operation in `uses` is on `ctx.clockify`, bound to the workspace.

`ctx` has `workspaceId`, `addonId`, `publicOrigin`, `parentOrigin`, `claims`, `request`, `clockify`, `settings`, `jobs`, `db`, `payload`, `event`.

- `links`: Signed links to this installation's public link pages.

From the required-fields-audit example, `src/handlers/webhooks.changes.ts`:

```ts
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
```

Run `npm run regenerate`, write the handler, then `npm run verify`. The signed test sends each event example and expects success. `npm run studio` sends an example again with the same idempotency key, to show how the add-on handles a repeated delivery.
