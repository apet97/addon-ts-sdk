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

`page(id)` from `src/generated/pages.js` gives the title, the default style and one button for each action of the page. `defineComponent` from `@apet97/clockify-addon-sdk/ui/component` returns the HTML with the frame policy. An action returns `{ message }` to show text below its button.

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
- `outside`: The services in `outside` of the spec, by ID, such as `ctx.outside.mail.fetch("/send", init)`. It is the only way to call a host outside Clockify. The generated context types them with `WithOutside`; without a declaration there is nothing to call.
- `variables`: The operator's values of `variables` in the spec, by name, checked at startup. Never log a secret one.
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
- From `@apet97/clockify-addon-sdk/define`: `timeEntriesIn(ctx.clockify, window, { userId })` yields each finished entry that starts in the window (`timeEntries.listForUser` in `uses`), for every user when `userId` is left out (then `users.list` in `uses` too). Build the window with `ctx.days(from, to)` or `dayWindow(from, to, timeZone)`. Read entries this way, not with a direct `ctx.clockify.timeEntries.listForUser` call that sends `start` and `end`: `npm run verify` rejects that call (`local-time.md` says why). `listAll(ctx.clockify.tags.list)` reads every page or throws; `projectNames`, `workspaceCurrency`, `entryHours`, `round(value, 2)` and `csv(header, rows, { filename })` cover the rest of a report.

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
