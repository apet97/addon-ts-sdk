import { table } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { calendarOf } from "../lib/periods.js";
import { database, summaries, summaryColumns } from "../lib/retainers.js";

const handler: ComponentHandler<"components.overview"> = async (ctx) => {
  const { workspaceSettings } = await ctx.clockify.workspaces.get();
  const rows = await summaries(
    database(ctx.db),
    ctx.workspaceId,
    calendarOf(workspaceSettings),
    Date.now(),
  );
  return defineComponent({
    ...page("components.overview"),
    body: table({
      caption: "Retainers in their current period",
      columns: summaryColumns(false),
      rows,
      key: ({ retainer: { target } }) => `${target.kind}:${target.id}`,
      order: (a, b) =>
        a.retainer.target.name.localeCompare(b.retainer.target.name),
      empty:
        "No retainers yet. An administrator adds them in the add-on settings.",
    }),
  })(ctx);
};
export default handler;
