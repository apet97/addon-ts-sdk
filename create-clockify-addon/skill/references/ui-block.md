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

`ctx` has `workspaceId`, `addonId`, `publicOrigin`, `parentOrigin`, `claims`, `request`, `clockify`, `settings`, `jobs`, `db`, `userId`, `body`.

- `links`: Signed links to this installation's public link pages.

```ts
import type { ComponentHandler } from "../generated/handlers.js";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import { page } from "../generated/pages.js";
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
import { database } from "../lib/entries.js";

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
        "SELECT description, started, lacks FROM audited_entries WHERE workspace_id = ? AND user_id = ? AND lacks <> '' ORDER BY started DESC LIMIT ?",
        [ctx.workspaceId, ctx.userId, SHOWN_ENTRIES],
      ),
    ),
  ]);
  const received = counted[0] ? sqlInt(counted[0].received, "received") : 0;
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
          `${sqlText(row.started, "started")} · ${sqlText(row.description, "description") || "No description"} · missing ${sqlText(row.lacks, "lacks")}`,
      ),
    ],
  })(ctx);
};
export default handler;
```

The signed test renders each page with the Clockify frame policy and checks its access level. `npm run studio` previews each page for a role and theme, with synthetic workspace data.
