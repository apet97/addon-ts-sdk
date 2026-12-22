# Add a page or UI block

A component is a page that Clockify shows in a frame: the sidebar, a widget, a tab, an invoice action or a block in the time entry actions. Declare it in `components`. The generator adds `src/handlers/components.<id>.ts` and a file for each action and view of the page. See the [component fields](spec.md#component).

```json
{
  "components": {
    "panel": {
      "type": "timeentries.action.uiblocks",
      "uses": ["workspaces.get"],
      "actions": {
        "refresh": {}
      }
    }
  }
}
```

`page(id)` from `src/generated/pages.js` gives the title, the default style and one button for each action of the page that needs no fields. `defineComponent` from `@apet97/clockify-addon-sdk/ui/component` returns the HTML with the frame policy. The handler of the page is the one place that draws it. After an action succeeds, the page script runs that handler again and shows the new content, so an action stores its result and returns `{ message }`. A refusal (`FormError`, `HttpError` or a `status` of `refused` or `failed`) leaves the page as it is, with what the person typed.

| The page must                                | Write                                                                                                                                                                                 |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| show the result of an action                 | Store it in the action and read it in the page handler.                                                                                                                               |
| show a period or a filter                    | A `form` without `action`. Read its fields with `parseQuery(fields, ctx.request.query)` and give the same values back in `values`.                                                    |
| change one row of a table                    | A `form` in a column, with `hidden({ id, value })` for the record. The action checks that the record exists and that this person may change it.                                       |
| change a saved record or setting             | `values` with the saved values. Without them a field shows its default, and the next save writes that default over the saved value. `values: {}` is right only when nothing is saved. |
| show a list that is too long to read at once | `const part = rowPart(ctx.request.query)`, read `part.limit` rows from `part.offset`, count them all, and give `{ rows, total, part }` to `table` or `list`.                          |
| show only the newest rows                    | Give `total`, so that the page says how many there are.                                                                                                                               |
| offer names for IDs                          | `{ ...dropdown({ id, name, value, allowedValues: ids }), labels }`, with `labels` from ID to name. More than 7 options show as a select list.                                         |
| show the progress of a job                   | A `form` without `action` and with `fields: []` and `submit: "Refresh"`.                                                                                                              |

```json
{
  "components": {
    "rules": {
      "type": "sidebar",
      "accessLevel": "ADMINS",
      "actions": {
        "save": {
          "body": {
            "name": "string",
            "hours": "number"
          }
        },
        "remove": {
          "body": {
            "rule": "string"
          }
        }
      }
    }
  }
}
```

```ts
import { number, text } from "@apet97/clockify-addon-sdk/define";
import {
  date,
  form,
  FormError,
  hidden,
  html,
  parseQuery,
  table,
} from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";

const period = [
  date({ id: "from", name: "From", value: "2026-12-01", required: true }),
  date({ id: "to", name: "To", value: "2026-12-31", required: true }),
];

const handler: ComponentHandler<"components.rules"> = async (ctx) => {
  const { from, to } = parseQuery(period, ctx.request.query);
  if (to < from) throw new FormError({ to: "Choose a day after From." });
  const rules = await ctx.storage.list<{ hours: number }>("rules");
  return defineComponent({
    ...page("components.rules"),
    body: [
      // No action: the form chooses what this page shows.
      form({
        id: "period",
        fields: period,
        submit: "Show",
        values: { from, to },
      }),
      html`<p>Rules from ${from} to ${to}</p>`,
      table({
        caption: "Rules",
        rows: rules.items,
        key: ({ key }) => key,
        empty: "No rules yet.",
        columns: [
          { label: "Name", value: ({ key }) => key, rowHeader: true },
          { label: "Hours", value: ({ value }) => value.hours },
          {
            label: "Change",
            // A button in each row: the hidden field names the record.
            value: ({ key }) =>
              form({
                id: `remove-${key}`,
                action: "/actions/remove",
                fields: [hidden({ id: "rule", value: key })],
                submit: "Remove",
              }),
          },
        ],
      }),
      form({
        id: "save",
        action: "/actions/save",
        fields: [
          text({ id: "name", name: "Name", value: "", required: true }),
          number({ id: "hours", name: "Hours", value: 8 }),
        ],
        submit: "Add rule",
        values: {},
      }),
    ],
  })(ctx);
};
export default handler;
```

```ts
import { FormError } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { ActionHandler } from "../generated/handlers.js";

const handler: ActionHandler<"components.rules.actions.save"> = async (ctx) => {
  const { name, hours } = ctx.body;
  // The name becomes part of a form ID on the page.
  if (!/^[\w-]{1,40}$/.test(name))
    throw new FormError({ name: "Use letters, digits, - and _." });
  await ctx.storage.put("rules", name, { hours });
  return { message: `Saved ${name}.` };
};
export default handler;
```

`npm run verify` refuses an action that no page can call (`E_ACTION_UNREACHABLE`): draw a form with its path. It also refuses a `table` or `list` whose rows come from `.slice(0, …)` or an SQL `LIMIT` and that has no `total` (`E_ROWS_CUT`).

The handler type is `ComponentHandler<"components.<id>">`. An action handler has the type `ActionHandler<"components.<id>.actions.<action>">` and gets the same context. It returns `{ ok: true }` or `{ message }`.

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
- `outside`: The services in `outside` of the spec, by ID, such as `ctx.outside.mail.fetch("/search", init)`. A job sends them messages with `ctx.deliver`. There is no other way to call a host outside Clockify. The generated context types them with `WithOutside`; without a declaration there is nothing to call.
- `secrets`: The secrets of this installation that a person types or the add-on makes, encrypted at rest. Keep a signing secret, a bot token or a private address here, not in a table or in `storage`. Uninstall deletes them. The operator's values for every installation are the `variables` of a service in `outside`.
- `now`: The time in milliseconds since the epoch, on the add-on's clock (the `now` given to `instantiate`): the real time in production, Clockify's time under `checkInvariants` and the local host. Read the time here, not from `Date.now()` or `new Date()`, so that tests run the handler at the dates they choose.
- `userId`: The Clockify user who opened the page, from the verified token.
- `body`: The request body, after `parseBody` or the `body` declaration when the route has one. A throw from `parseBody` answers HTTP 400.
- `query`: The query parameters: the declared ones checked and converted (a bad one answers HTTP 400), otherwise the first value of each.
- `params`: The `:name` segments of the route path, such as `jobId` for `/api/sweeps/:jobId`.
- `timeZone`: The viewer's IANA time zone from the verified token, or UTC when the token has none.
- `days`: The instants that bound the calendar days `from` through `to` (inclusive, YYYY-MM-DD) in the viewer's time zone, or in `timeZone`. A bad day or `to` before `from` throws HttpError 400.

Let the SDK check the request instead of parsing it in the handler:

- `"query": { "start": "date", "end": "date", "top": "integer?" }` on a view or action, and `"body": { "from": "date", "userIds": "string[]" }` on an action, check and convert each field before the handler runs. A missing or malformed field answers 400 with `{ errors: { <field>: <message> } }`; `ctx.query` and `ctx.body` hold the typed values. Types: `string`, `date` (a real YYYY-MM-DD day), `number`, `integer`, `boolean`, `string[]`; add `?` for optional.
- A view or action path can name segments, such as `"/api/sweeps/:jobId"`. `ctx.params.jobId` holds the decoded segment. A component, settings or webhook path cannot, since Clockify calls it at its exact path.
- `ctx.days(from, to)` gives `{ start, end }` instants for calendar days `from` through `to` in the viewer's time zone (`ctx.timeZone`, from the token), or pass a zone such as `"UTC"`. A bad day or a reversed range answers 400.
- `throw new HttpError(404, "No such sweep.")` answers `{ "error": "No such sweep." }` with that status.
- A Clockify call that fails because the record does not exist answers 404 `{ "error": … }` by itself. Clockify answers an unknown or malformed ID with HTTP 400 code 501, such as `Project doesn't belong to Workspace`, and only rarely 404; the SDK treats both as not found. So `await ctx.clockify.projects.get({ projectId })` needs no `try`. To answer with your own message, catch and test `classifyClockifyError(error)?.code === "not_found"` from `@apet97/clockify115-sdk/errors`. The error has `statusCode`, not `status`.
- An update such as `tags.update` or `projects.update` is a PUT: it replaces the record, and Clockify refuses a tag without its name. Build the body from the record you read with the helper the stub names: `ctx.clockify.tags.update({ tagId: tag.id, body: tagUpdate.body(tag, { archived: true }) })`, with `tagUpdate` from `@apet97/clockify115-sdk/updates`.
- A request without a token answers 401. A request with a token but from another origin, or without the page's same-origin headers (`Origin` on a POST, `Sec-Fetch-Site: same-origin` on a GET), answers 403. A plain `curl` with a token therefore gets 403: test the route as `offline-test.md` shows, which sends what the page sends.
- `accessLevel: "ADMINS"` already answers 403 to anyone else; do not check `ctx.claims.workspaceRole` again.
- From `@apet97/clockify-addon-sdk/define`: `timeEntriesIn(ctx.clockify, window, { userId, types: ["REGULAR"] })` yields each finished entry of working time that starts in the window (`timeEntries.listForUser` in `uses`), for every user when `userId` is left out (then `users.list` in `uses` too). Build the window with `ctx.days(from, to)` or `dayWindow(from, to, timeZone)`. Read entries this way, not with a direct `ctx.clockify.timeEntries.listForUser` call that sends `start` and `end`: `npm run verify` rejects that call (`local-time.md` says why). `listAll(ctx.clockify.tags.list)` reads every page or throws; `projectNames`, `workspaceCurrency`, `entryHours`, `round(value, 2)` and `csv(header, rows, { filename })` cover the rest of a report.

```ts
import type { ComponentHandler } from "../generated/handlers.js";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import { page } from "../generated/pages.js";
// ctx.clockify is bound to this workspace, so leave out workspaceId. Parameters, `?` when optional:
//   ctx.clockify.workspaces.get()
//     Helper: const currency = await workspaceCurrency(ctx.clockify);
//     workspaceCurrency comes from "@apet97/clockify-addon-sdk/define". It gives the default currency code, such as "USD". Clockify amounts are in its minor units.
const handler: ComponentHandler<"components.panel"> = defineComponent(
  page("components.panel"),
);
export default handler;
```

```ts
import type { ActionHandler } from "../generated/handlers.js";

const handler: ActionHandler<"components.panel.actions.refresh"> = () => ({
  ok: true,
});
export default handler;
```

From the required-fields-audit example, `src/handlers/components.audit.ts`:

```ts
import { sql, sqlInt, sqlText } from "@apet97/clockify-addon-sdk/stores/sql";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import { requiredEntryFields } from "@apet97/clockify115-sdk/timer";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { database, lacksAny } from "../lib/entries.js";

const SHOWN_ENTRIES = 50;

const handler: ComponentHandler<"components.audit"> = async (ctx) => {
  const db = database(ctx.db);
  const { workspaceSettings } = await ctx.clockify.workspaces.get();
  const required = requiredEntryFields(workspaceSettings);
  const [counted, missing] = await Promise.all([
    db.run(
      sql(
        "SELECT received FROM entry_counts WHERE workspace_id = ? AND user_id = ?",
        [ctx.workspaceId, ctx.userId],
      ),
    ),
    db.run(
      sql(
        `SELECT description, started, lacks FROM audited_entries WHERE workspace_id = ? AND user_id = ? AND ${lacksAny(required)} ORDER BY started DESC LIMIT ?`,
        [ctx.workspaceId, ctx.userId, SHOWN_ENTRIES],
      ),
    ),
  ]);
  const received = counted[0] ? sqlInt(counted[0].received, "received") : 0;
  const stillRequired = (lacks: string) =>
    required.filter((field) => lacks.split(", ").includes(field)).join(", ");
  return defineComponent({
    ...page("components.audit"),
    body: [
      required.length
        ? `This workspace requires ${required.join(", ")} on each entry.`
        : "This workspace requires no entry fields.",
      `Entry changes received for you: ${received}.`,
      missing.length
        ? `Your entries that miss a required field (latest ${SHOWN_ENTRIES}):`
        : "None of your entries miss a required field.",
      ...missing.map(
        (row) =>
          `${sqlText(row.started, "started")} · ${sqlText(row.description, "description") || "No description"} · missing ${stillRequired(sqlText(row.lacks, "lacks"))}`,
      ),
    ],
  })(ctx);
};
export default handler;
```

The signed test renders each page with the Clockify frame policy and checks its access level. `npm run studio` previews each page for a role and theme, with synthetic workspace data.
