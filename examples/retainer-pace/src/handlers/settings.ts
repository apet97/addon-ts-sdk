import { form, table } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { retainerFields, targetFields } from "../lib/forms.js";
import { database, retainerColumns, retainers } from "../lib/retainers.js";

const handler: ComponentHandler<"settings"> = async (ctx) => {
  const rows = await retainers(database(ctx.db), ctx.workspaceId);
  return defineComponent({
    ...page("settings"),
    body: [
      "Webhooks keep each total current. Reconcile compares the totals with the detailed report every hour; run it now to correct them at once.",
      table({
        caption: "Retainers",
        columns: retainerColumns,
        rows,
        key: ({ target }) => `${target.kind}:${target.id}`,
        order: (a, b) => a.target.name.localeCompare(b.target.name),
        empty: "No retainers yet. Add one with the form below.",
      }),
      form({
        id: "save",
        action: "/actions/save",
        fields: retainerFields,
        submit: "Save retainer",
        values: {
          startDay: new Date(ctx.now()).toISOString().slice(0, 10),
          timeZone:
            typeof ctx.claims.timezone === "string"
              ? ctx.claims.timezone
              : "UTC",
        },
      }),
      form({
        id: "remove",
        action: "/actions/remove",
        fields: targetFields,
        submit: "Remove retainer",
        values: {},
      }),
    ],
  })(ctx);
};
export default handler;
