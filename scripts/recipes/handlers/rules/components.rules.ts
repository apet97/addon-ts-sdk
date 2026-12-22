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
