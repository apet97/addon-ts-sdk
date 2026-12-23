import { userNames, viewerCalendar } from "@apet97/clockify-addon-sdk/define";
import { form, table } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { feeds } from "../lib/feeds.js";
import { definitionFields, feedFields } from "../lib/forms.js";

const handler: ComponentHandler<"components.exports"> = async (ctx) => {
  const { timeZone } = await viewerCalendar(ctx.clockify, ctx.claims);
  const names = await userNames(ctx.clockify);
  return defineComponent({
    ...page("components.exports"),
    body: [
      "Each export is an address that another tool opens on its own schedule. It gives data only while the admin who made it is an admin. Whoever has the address gets the data. Entries of limited accounts, such as people who only use a kiosk, can be missing.",
      table({
        caption: "Exports",
        rows: await feeds(ctx.storage),
        key: ({ id }) => id,
        empty: "No exports yet. Make one below.",
        columns: [
          { label: "ID", value: (feed) => feed.id },
          { label: "Name", value: (feed) => feed.name, rowHeader: true },
          { label: "Days", value: (feed) => feed.days },
          { label: "Time zone", value: (feed) => feed.timeZone },
          {
            label: "Made by",
            value: ({ owner }) =>
              names.get(owner) ?? "Someone who left the workspace",
          },
        ],
      }),
      form({
        id: "create",
        action: "/actions/create",
        fields: definitionFields,
        submit: "Make an export",
        values: { timeZone },
      }),
      form({
        id: "rotate",
        action: "/actions/rotate",
        fields: feedFields,
        submit: "Issue a new address",
        values: {},
      }),
      form({
        id: "revoke",
        action: "/actions/revoke",
        fields: feedFields,
        submit: "Remove the export",
        values: {},
      }),
    ],
  })(ctx);
};
export default handler;
