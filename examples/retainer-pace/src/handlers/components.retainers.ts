import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { calendarOf } from "../lib/periods.js";
import { database, describe, summaries } from "../lib/retainers.js";

const handler: ComponentHandler<"components.retainers"> = async (ctx) => {
  const { workspaceSettings } = await ctx.clockify.workspaces.get();
  const calendar = calendarOf(workspaceSettings);
  const list = await summaries(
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
            `Unknown rounding setting "${calendar.rounding.setting}": entries count unrounded.`,
          ]
        : []),
      ...(list.length
        ? list.flatMap((summary) => describe(summary, true))
        : ["No retainers yet. Add them in the add-on settings."]),
    ],
  })(ctx);
};
export default handler;
