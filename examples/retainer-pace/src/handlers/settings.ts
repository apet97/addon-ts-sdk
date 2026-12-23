import { viewerCalendar } from "@apet97/clockify-addon-sdk/define";
import { form, hidden, table } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import { dayIn } from "@apet97/clockify115-sdk/dates";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { retainerFields } from "../lib/forms.js";
import { database, retainerColumns, retainers } from "../lib/retainers.js";

const handler: ComponentHandler<"settings"> = async (ctx) => {
  const { timeZone } = await viewerCalendar(ctx.clockify, ctx.claims);
  const rows = await retainers(database(ctx.db), ctx.workspaceId);
  return defineComponent({
    ...page("settings"),
    body: [
      "Webhooks keep each total current. Reconcile compares the entries with Clockify every hour; run it now to correct them at once.",
      table({
        caption: "Retainers",
        columns: [
          ...retainerColumns,
          {
            label: "Remove",
            value: ({ target: { kind, id } }) =>
              form({
                id: `remove-${kind}-${id}`,
                action: "/actions/remove",
                fields: [
                  hidden({ id: "target", value: kind }),
                  hidden({ id: "id", value: id }),
                ],
                submit: "Remove",
              }),
          },
        ],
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
          startDay: dayIn(ctx.now(), timeZone),
          timeZone,
        },
      }),
    ],
  })(ctx);
};
export default handler;
