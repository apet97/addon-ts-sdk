# Add a page or UI block

A component is a page that Clockify shows in a frame: the sidebar, a widget, a tab, an invoice action or a block in the time entry actions. Declare it in `components`, then run `npm run regenerate`. The generator adds `src/handlers/components.<id>.ts` and a file for each action and view. See the [component fields](spec.md#component).

{{json rules}}

{{handler rules components.rules}}

{{handler rules components.rules.actions.save}}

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

| The page must                                | Write                                                                                                                                                                                                                                                                                                               |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| show the result of an action                 | Store it in the action and read it in the page handler.                                                                                                                                                                                                                                                             |
| show a period or a filter                    | A `form` without `action`. Read its fields with `parseQuery(fields, ctx.request.query)` and give the same values back in `values`.                                                                                                                                                                                  |
| change one row of a table                    | A `form` in a column, with `hidden({ id, value })` for the record. Give `values` for each other field. The action checks that the record exists and that this person can change it.                                                                                                                                 |
| change a saved record or setting             | `values` with the saved values. Without them a field shows its default, and the next save writes that default over the saved value. `values: {}` is right only when nothing is saved.                                                                                                                               |
| show a list that is too long to read at once | `const part = rowPart(ctx.request.query)`, with `rowPart` from `@apet97/clockify-addon-sdk/ui/blocks`. Read `part.limit` rows from `part.offset`, count all rows, and give `{ rows, total, part }` to `table` or `list`.                                                                                            |
| show only the newest rows                    | `total`, so that the page says how many there are.                                                                                                                                                                                                                                                                  |
| offer names for IDs                          | `{ ...dropdown({ id, name, value, allowedValues: ids }), labels }`, with `labels` from ID to name. More than 7 options show as a select list.                                                                                                                                                                       |
| read a file                                  | `file({ id, name, accept })`. The action gets the text of the file, which must be UTF-8. The whole form can have 1 MiB, unless the runtime sets `maxBodyBytes`.                                                                                                                                                     |
| give a file, such as a CSV or a PDF          | A `form` whose action returns `csv(header, rows, { filename })` from `@apet97/clockify-addon-sdk/define`, or `httpResponse` with the bytes in `body` and the header `content-disposition: attachment; filename="…"`. The page saves the file and keeps the choices in the form. A plain link to a view answers 401. |
| show the progress of a job                   | A `form` without `action`, with `fields: []` and `submit: "Refresh"`.                                                                                                                                                                                                                                               |

`page(id)` from `src/generated/pages.js` gives the title, the default style and one button for each action that needs no fields. `defineComponent` from `@apet97/clockify-addon-sdk/ui/component` returns the HTML with the frame policy.

Before you write a view or an action, read `view-action.md`: it says what the SDK checks in a request, and names the helpers for time entries, lists and errors.

The handler type is `ComponentHandler<"components.<id>">`. An action handler is `ActionHandler<"components.<id>.actions.<action>">`, with the same context. {{has ComponentContext}}

The signed test renders each page with the Clockify frame policy and checks its access level. `npm run studio` previews each page for a role and theme, with synthetic data.
