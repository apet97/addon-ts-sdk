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

`page(id)` from `src/generated/pages.js` gives the title, the default style and one button for each action of the page that needs no fields. `defineComponent` from `@apet97/clockify-addon-sdk/ui/component` returns the HTML with the frame policy. The handler of the page is the one place that draws it. After an action succeeds, the page script runs that handler again and shows the new content, so an action stores its result and returns `{ message }`. A refusal (`FormError`, `HttpError` or a `status` of `refused` or `failed`) leaves the page as it is, with what the person typed.

| The page must | Write |
| --- | --- |
| show the result of an action | Store it in the action and read it in the page handler. |
| show a period or a filter | A `form` without `action`. Read its fields with `parseQuery(fields, ctx.request.query)` and give the same values back in `values`. |
| change one row of a table | A `form` in a column, with `hidden({ id, value })` for the record. The action checks that the record exists and that this person may change it. |
| change a saved record or setting | `values` with the saved values. Without them a field shows its default, and the next save writes that default over the saved value. `values: {}` is right only when nothing is saved. |
| show a list that is too long to read at once | `const part = rowPart(ctx.request.query)`, read `part.limit` rows from `part.offset`, count them all, and give `{ rows, total, part }` to `table` or `list`. |
| show only the newest rows | Give `total`, so that the page says how many there are. |
| offer names for IDs | `{ ...dropdown({ id, name, value, allowedValues: ids }), labels }`, with `labels` from ID to name. More than 7 options show as a select list. |
| read a file | `file({ id, name, accept })`. The action gets the text of the file, which must be UTF-8. The whole form can have 1 MiB, unless the runtime sets `maxBodyBytes`. |
| show the progress of a job | A `form` without `action` and with `fields: []` and `submit: "Refresh"`. |

Before you write a view or an action, read `view-action.md`: the SDK checks the fields, the person and the origin of a request, and it has helpers for time entries, lists and errors.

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
import { number, text, type DataItem } from "@apet97/clockify-addon-sdk/define";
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
  // list gives 100 values at a time, so read until no more follow.
  const rules: DataItem<{ hours: number }>[] = [];
  let after: string | undefined;
  do {
    const part = await ctx.storage.list<{ hours: number }>("rules", { after });
    rules.push(...part.items);
    after = part.next;
  } while (after);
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
        rows: rules,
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
          number({
            id: "hours",
            name: "Hours",
            value: 8,
            fractions: true,
            required: true,
          }),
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

`npm run verify` refuses an action that no page can call (`E_ACTION_UNREACHABLE`): draw a form with its path. When only a caller outside the pages uses the action, name that caller in `calledBy` of the action; the proposal shows it. `npm run ready` calls each action as a plain member with the ID of another person's record, and refuses one that changes such a record (`actions.access`). Clockify checks the calls of `ctx.clockify` in an action, but not what a job does or what you write into your own tables: compare the person with `ctx.userId`, use `isAdmin(ctx)`, or set `accessLevel` to `ADMINS`. When every member may do it, say why in `forOthers` of the action. `verify` also refuses a `table` or `list` without `total` whose rows come from `.slice(0, …)`, an SQL `LIMIT` or the first page of `ctx.storage.list` (`E_ROWS_CUT`), and a field without `required: true` that the `body` of the action declares without `?` (`E_FIELD_EMPTY`).

The handler type is `ComponentHandler<"components.<id>">`. An action handler has the type `ActionHandler<"components.<id>.actions.<action>">` and gets the same context. It returns `{ ok: true }` or `{ message }`. `ctx` has `workspaceId`, `addonId`, `publicOrigin`, `parentOrigin`, `claims`, `request`, `clockify`, `settings`, `jobs`, `links`, `db`, `storage`, `outside`, `variables`, `secrets`, `now`, `userId`, `body`, `query`, `params`, `timeZone`, `days`. `context.md` says what each of them is.

The signed test renders each page with the Clockify frame policy and checks its access level. `npm run studio` previews each page for a role and theme, with synthetic workspace data.
