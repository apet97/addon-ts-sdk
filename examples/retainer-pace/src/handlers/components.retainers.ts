import { html, table } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { calendarOf } from "../lib/periods.js";
import { database, summaries, summaryColumns } from "../lib/retainers.js";

const handler: ComponentHandler<"components.retainers"> = async (ctx) => {
  const { workspaceSettings } = await ctx.clockify.workspaces.get();
  const calendar = calendarOf(workspaceSettings);
  const rows = await summaries(
    database(ctx.db),
    ctx.workspaceId,
    calendar,
    Date.now(),
  );
  return defineComponent({
    ...page("components.retainers"),
    body: [
      ...(calendar.rounding.kind === "unknown"
        ? [
            html`<p>
              Unknown rounding setting "${calendar.rounding.setting}": entries
              count unrounded.
            </p>`,
          ]
        : []),
      table({
        caption: "Retainers in their current period",
        columns: summaryColumns(true),
        rows,
        key: ({ retainer: { target } }) => `${target.kind}:${target.id}`,
        order: (a, b) =>
          a.retainer.target.name.localeCompare(b.retainer.target.name),
        empty: "No retainers yet. Add them in the add-on settings.",
      }),
    ],
  })(ctx);
};
export default handler;
