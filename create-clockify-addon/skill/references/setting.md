# Add a setting

Pick the kind. With `managed`, Clockify shows a form from the manifest. Each setting ID is a key of `ctx.settings` in every handler, with a type from the setting type. See the [setting fields](spec-parts.md#setting).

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

`lifecycle.settingsUpdated` runs after an admin saves the form. `npm run studio` saves managed settings from a form built from the manifest. Clockify waits for its answer, so the handler has 7 s, and nobody saw Clockify send the event again. Clockify can also refuse a write for its rate limit. For work on many records, let the handler start a job with `ctx.jobs.start`, and send each write there with `writeOnce`, which waits and sends it again. See `background-job.md`. When the handler fails after a rate limit, or takes longer, the kit reports it with this advice.

A `NUMBER` setting takes whole numbers only. Clockify's form accepts any number, so the add-on refuses 15.5 with HTTP 400 and a message that names the field, and `ctx.settings` keeps the earlier value. When a fraction makes sense, such as 7.5 hours, set `"fractions": true`. Then check each column and calculation that gets the value: an `INTEGER` column cannot hold 7.5 in PostgreSQL. The proposal shows which numbers the setting takes. The `number` field of a form on the add-on's own page works the same way. Clockify's form saves when a changed field loses focus, and each save sends one `SETTINGS_UPDATED`. A field that an admin empties arrives as 0, and -3 arrives as 3, so decide what 0 does. The proposal asks it as `settings.zero`.

A `TXT` or `LINK` setting may leave out `value`, or give `""`, for an empty default. Clockify needs at least one character, so the manifest carries a single space, and `ctx.settings` reads a value of exactly one space as `""`.

A dropdown of people (`USER_DROPDOWN_SINGLE` or `USER_DROPDOWN_MULTIPLE`) cannot start empty. The manifest needs a `value`, and at installation Clockify sets it to the person who installs the add-on. So "nobody chosen yet" is not possible with `managed`. When the request needs it, use `hosted`: the add-on draws the form and can offer "nobody". With `managed`, give any text as the `value`, such as `"installer"`, or `["installer"]` for `USER_DROPDOWN_MULTIPLE`, and treat an ID that `users.list` does not know as the installer.

A managed dropdown has fixed values. When an admin picks a record of the workspace, such as a tag, a project or an expense category, use `hosted`. Draw the field with `dropdown` and `labels`, as in `ui-block.md`, and store the ID, because a name can change.

The handler type is `LifecycleHandler<"lifecycle.settingsUpdated">`. `ctx` has `workspaceId`, `addonId`, `publicOrigin`, `parentOrigin`, `claims`, `request`, `clockify`, `settings`, `jobs`, `links`, `db`, `storage`, `outside`, `variables`, `secrets`, `now`, `payload`. `context.md` says what each of them is.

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
    "uses": ["workspaces.get", "users.list"],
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

From the required-fields-audit example, `src/handlers/settings.ts`. What it imports from `../lib/entries.js` is in `examples/required-fields-audit/src/lib/entries.ts` of the SDK repository.

```ts
import { userNames } from "@apet97/clockify-addon-sdk/define";
import { sql, sqlInt, sqlText } from "@apet97/clockify-addon-sdk/stores/sql";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import { requiredEntryFields } from "@apet97/clockify115-sdk/timer";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { database, lacksAny } from "../lib/entries.js";

const handler: ComponentHandler<"settings"> = async (ctx) => {
  const [{ workspaceSettings }, names, backfill] = await Promise.all([
    ctx.clockify.workspaces.get(),
    userNames(ctx.clockify),
    ctx.storage.get<{ at: number }>("backfill", "finished"),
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
        name: names.get(userId) ?? "Someone who left the workspace",
        missing: sqlInt(row.missing, "missing"),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  const total = counts.reduce((sum, { missing }) => sum + missing, 0);
  return defineComponent({
    ...page("settings"),
    body: [
      "Run backfill to check the last 30 days of entries for every user. Webhooks keep the result current. Run it again after the workspace requires another field, or after a project, task or tag is deleted: Clockify sends no webhook for the entries that used it.",
      backfill
        ? `The last backfill finished at ${new Date(backfill.value.at).toISOString().slice(0, 16).replace("T", " ")} UTC.`
        : "No backfill has finished yet.",
      `${total} entries miss a required field.`,
      ...counts.map(({ name, missing }) => `${name}: ${missing}`),
    ],
  })(ctx);
};
export default handler;
```
