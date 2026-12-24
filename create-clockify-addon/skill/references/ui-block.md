# Add a page or UI block

A component is a page that Clockify shows in a frame: the sidebar, a widget, a tab, an invoice action or a block in the time entry actions. Declare it in `components`, then run `npm run regenerate`. The generator adds `src/handlers/components.<id>.ts` and a file for each action and view. See the [component fields](spec.md#component).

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

## What an action returns

An action returns `{ ok: true }` or `{ message }`. When the request says what the action answers, return exactly that. Without `message` the page shows Done.

Only the page handler draws the page. An action stores its result. When it succeeds, the page script runs the page handler again and shows the new content. A refusal (`FormError`, `HttpError` or a `status` of `refused` or `failed`) leaves the page as it is, with the typed values.

## Rules

- **Check the person.** Clockify checks the `ctx.clockify` calls of an action. It does not check your tables or what a job does. Compare the person with `ctx.userId`, use `isAdmin(ctx)`, or set `accessLevel` to `ADMINS`. When every member can do it, say why in `forOthers` of the action. `npm run ready` calls each action as a plain member with the ID of another person's record, and refuses a change to it (`actions.access`).
- A page must call each action, or `npm run verify` refuses it (`E_ACTION_UNREACHABLE`). Draw a form with its path. When only a caller outside the pages uses it, name that caller in `calledBy` of the action. The proposal shows it.
- A `table` or `list` without `total` must get all rows. `verify` refuses rows from `.slice(0, …)`, an SQL `LIMIT` or the first page of `ctx.storage.list` (`E_ROWS_CUT`).
- Set `required: true` on a field that the `body` of the action declares without `?` (`E_FIELD_EMPTY`). The page does not send a `readOnly` field: use `hidden()` for a value that nobody changes.
- Ask for a day with `date()`, never with a text field that says `YYYY-MM-DD` (`E_DATE_TYPED`).

## What to write

| The page must | Write |
| --- | --- |
| show the result of an action | Store it in the action and read it in the page handler. |
| show a period or a filter | A `form` without `action`. Read its fields with `parseQuery(fields, ctx.request.query)` and give the same values back in `values`. |
| change one row of a table | A `form` in a column, with `hidden({ id, value })` for the record. Give `values` for each other field. The action checks that the record exists and that this person can change it. |
| change a saved record or setting | `values` with the saved values. Without them a field shows its default, and the next save writes that default over the saved value. `values: {}` is right only when nothing is saved. |
| show a list that is too long to read at once | `const part = rowPart(ctx.request.query)`, with `rowPart` from `@apet97/clockify-addon-sdk/ui/blocks`. Read `part.limit` rows from `part.offset`, count all rows, and give `{ rows, total, part }` to `table` or `list`. |
| show only the newest rows | `total`, so that the page says how many there are. |
| offer names for IDs | `{ ...dropdown({ id, name, value, allowedValues: ids }), labels }`, with `labels` from ID to name. More than 7 options show as a select list. |
| read a file | `file({ id, name, accept })`. The action gets the text of the file, which must be UTF-8. The whole form can have 1 MiB, unless the runtime sets `maxBodyBytes`. |
| give a file, such as a CSV or a PDF | A `form` whose action returns `csv(header, rows, { filename })` from `@apet97/clockify-addon-sdk/define`, or `httpResponse` with the bytes in `body` and the header `content-disposition: attachment; filename="…"`. The page saves the file and keeps the choices in the form. A plain link to a view answers 401. |
| show the progress of a job | A `form` without `action`, with `fields: []` and `submit: "Refresh"`. |

`page(id)` from `src/generated/pages.js` gives the title, the default style and one button for each action that needs no fields. `defineComponent` from `@apet97/clockify-addon-sdk/ui/component` returns the HTML with the frame policy.

Before you write a view or an action, read `view-action.md`: it says what the SDK checks in a request, and names the helpers for time entries, lists and errors.

The handler type is `ComponentHandler<"components.<id>">`. An action handler is `ActionHandler<"components.<id>.actions.<action>">`, with the same context. `ctx` has `workspaceId`, `addonId`, `publicOrigin`, `parentOrigin`, `claims`, `request`, `clockify`, `settings`, `jobs`, `links`, `db`, `storage`, `outside`, `variables`, `secrets`, `now`, `userId`, `body`, `query`, `params`, `timeZone`, `days`. `context.md` says what each of them is.

The signed test renders each page with the Clockify frame policy and checks its access level. `npm run studio` previews each page for a role and theme, with synthetic data.
