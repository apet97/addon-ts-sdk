import { viewerCalendar } from "@apet97/clockify-addon-sdk/define";
import { form, table } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { choices } from "../lib/choices.js";
import { feeds, type FeedDefinition } from "../lib/feeds.js";
import { definitionFields, feedFields } from "../lib/forms.js";

const range = ({ range }: FeedDefinition) =>
  range.kind === "last"
    ? `Last ${range.days} days`
    : `${range.from} to ${range.through}`;

const handler: ComponentHandler<"components.feeds"> = async (ctx) => {
  const { timeZone } = await viewerCalendar(ctx.clockify, ctx.claims);
  const records = await choices(ctx.clockify);
  const names = records.users;
  return defineComponent({
    ...page("components.feeds"),
    body: [
      "Each feed is a URL that Excel or Power BI can refresh on a schedule. It serves data only while the admin who defined it is still an admin. Rotate a feed to replace its URL, or revoke it to stop it.",
      table({
        caption: "Feeds",
        columns: [
          { label: "ID", value: (feed: FeedDefinition) => feed.id },
          { label: "Name", value: (feed) => feed.name },
          { label: "Metrics", value: (feed) => feed.metrics.join(", ") },
          { label: "Group by", value: (feed) => feed.by.join(", ") || "none" },
          { label: "Period", value: range },
          { label: "Time zone", value: (feed) => feed.timeZone },
          {
            label: "Defined by",
            value: ({ owner }) =>
              names.get(owner) ?? "Someone who left the workspace",
          },
        ],
        rows: await feeds(ctx.storage),
        key: (feed) => feed.id,
        order: (a, b) => a.name.localeCompare(b.name),
        empty: "No feeds yet. Define one below.",
      }),
      form({
        id: "create",
        action: "/actions/create",
        fields: definitionFields(records),
        submit: "Create feed",
        values: {
          timeZone,
        },
      }),
      form({
        id: "rotate",
        action: "/actions/rotate",
        fields: feedFields,
        submit: "Issue a new URL",
        values: {},
      }),
      form({
        id: "revoke",
        action: "/actions/revoke",
        fields: feedFields,
        submit: "Revoke feed",
        values: {},
      }),
    ],
  })(ctx);
};
export default handler;
