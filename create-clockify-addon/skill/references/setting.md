# Add a setting

Pick the kind. With `managed`, Clockify shows a form from the manifest. Each setting ID is a key of `ctx.settings` in every handler, with a type from the setting type. See the [setting fields](spec.md#setting).

```json
{
  "settings": {
    "kind": "managed",
    "tabs": [
      {
        "id": "general",
        "name": "General",
        "settings": [
          {
            "id": "limit",
            "name": "Daily hours",
            "type": "NUMBER",
            "value": 8
          }
        ]
      }
    ]
  },
  "lifecycle": {
    "settingsUpdated": {}
  }
}
```

`lifecycle.settingsUpdated` runs after an admin saves the form. `npm run studio` saves managed settings from a form built from the manifest.

Clockify can refuse a write of this handler for its rate limit, and the handler has only a few seconds for its answer. Let the handler start a job with `ctx.jobs.start`, and send each write there with `writeOnce`, which waits and sends it again. See `background-job.md`.

A `NUMBER` setting takes whole numbers only. Clockify's form accepts any number, so the add-on refuses 15.5 with HTTP 400 and a message that names the field, and `ctx.settings` keeps the earlier value. When a fraction makes sense, such as 7.5 hours, set `"fractions": true`. Then check each column and calculation that gets the value: an `INTEGER` column cannot hold 7.5 in PostgreSQL. The proposal shows which numbers the setting takes. The `number` field of a form on the add-on's own page works the same way. Clockify's form saves when a changed field loses focus, and each save sends one `SETTINGS_UPDATED`. A field that an admin empties arrives as 0, and -3 arrives as 3, so decide what 0 does. The proposal asks it as `settings.zero`.

A `TXT` or `LINK` setting may leave out `value`, or give `""`, for an empty default. Clockify needs at least one character, so the manifest carries a single space, and `ctx.settings` reads a value of exactly one space as `""`.

A dropdown of people (`USER_DROPDOWN_SINGLE` or `USER_DROPDOWN_MULTIPLE`) cannot start empty. The manifest needs a `value`, and at installation Clockify sets it to the person who installs the add-on. So "nobody chosen yet" is not possible with `managed`. When the request needs it, use `hosted`: the add-on draws the form and can offer "nobody". With `managed`, give any text as the `value`, such as `"installer"`, or `["installer"]` for `USER_DROPDOWN_MULTIPLE`, and treat an ID that `users.list` does not know as the installer.

The handler type is `LifecycleHandler<"lifecycle.settingsUpdated">`.

- `workspaceId`: The workspace ID from the verified Clockify token.
- `addonId`: The add-on ID from the verified Clockify token.
- `publicOrigin`: The add-on's public base URL, which the manifest gives as `baseUrl`.
- `parentOrigin`: The exact Clockify origin that frames the add-on pages.
- `claims`: The claims of the verified Clockify token.
- `request`: The request: method, path, headers, query and body.
- `clockify`: The Clockify operations in `uses`, for this workspace. A component, a view and an action call with the viewer's token, and so with the viewer's rights. A webhook, a lifecycle hook, a job and a link page call with the installation token. `installed` and `deleted` have no client. Another operation throws `BridgeGuardError`.
- `settings`: The managed setting values. A field without a saved value has its declared value.
- `jobs`: Start this installation's declared jobs and read their subjects.
- `links`: Signed links to this installation's public link pages.
- `db`: The add-on's SQL database, or `undefined` with the memory store.
- `storage`: JSON storage confined to this installation. Uninstall deletes it.
- `outside`: The services in `outside` of the spec, by ID, such as `ctx.outside.mail.fetch("/search", init)`. A job sends them messages with `ctx.deliver`. There is no other way to call a host outside Clockify. The generated context types them with `WithOutside`; without a declaration there is nothing to call.
- `variables`: The operator's values of `variables` in the spec, by name, checked at startup. Never log a secret one.
- `secrets`: The secrets of this installation that a person types or the add-on makes, encrypted at rest. Keep a signing secret, a bot token or a private address here, not in a table or in `storage`. Uninstall deletes them. A value that the operator sets for every installation is a variable, not one of these.
- `now`: The time in milliseconds since the epoch, on the add-on's clock (the `now` given to `instantiate`): the real time in production, Clockify's time under `checkInvariants` and the local host. Read the time here, not from `Date.now()` or `new Date()`, so that tests run the handler at the dates they choose. A reading of Clockify is as old as its request: to compare which state is newer, take the time before the read.
- `payload`: The verified lifecycle payload.

```ts
import type { LifecycleHandler } from "../generated/handlers.js";

const handler: LifecycleHandler<"lifecycle.settingsUpdated"> = () => undefined;
export default handler;
```

With `hosted`, the add-on serves its own settings page. The generator adds `src/handlers/settings.ts`, a page handler, and a file for each action and view of the page. An action with `start` starts a job and has no handler file.

```json
{
  "settings": {
    "kind": "hosted",
    "actions": {
      "backfill": {
        "start": "backfill"
      }
    }
  },
  "jobs": {
    "backfill": {
      "concurrency": "one-per-workspace"
    }
  }
}
```

From the required-fields-audit example, `src/handlers/settings.ts`:

```ts
import { userNames } from "@apet97/clockify-addon-sdk/define";
import { sql, sqlInt, sqlText } from "@apet97/clockify-addon-sdk/stores/sql";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import { requiredEntryFields } from "@apet97/clockify115-sdk/timer";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { database, lacksAny } from "../lib/entries.js";

const handler: ComponentHandler<"settings"> = async (ctx) => {
  const [{ workspaceSettings }, names] = await Promise.all([
    ctx.clockify.workspaces.get(),
    userNames(ctx.clockify),
  ]);
  const required = requiredEntryFields(workspaceSettings);
  const rows = await database(ctx.db).run(
    sql(
      `SELECT user_id, CAST(COUNT(*) AS INTEGER) AS missing FROM audited_entries WHERE workspace_id = ? AND ${lacksAny(required)} GROUP BY user_id`,
      [ctx.workspaceId],
    ),
  );
  const counts = rows
    .map((row) => {
      const userId = sqlText(row.user_id, "user_id");
      return {
        name: names.get(userId) ?? userId,
        missing: sqlInt(row.missing, "missing"),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  const total = counts.reduce((sum, { missing }) => sum + missing, 0);
  return defineComponent({
    ...page("settings"),
    body: [
      "Run backfill to check the last 30 days of entries for every user. Webhooks keep the result current. Run it again after the workspace requires another field.",
      `${total} entries miss a required field.`,
      ...counts.map(({ name, missing }) => `${name}: ${missing}`),
    ],
  })(ctx);
};
export default handler;
```
