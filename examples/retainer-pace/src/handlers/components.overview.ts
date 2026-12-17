import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { calendarOf } from "../lib/periods.js";
import { database, describe, summaries } from "../lib/retainers.js";

const handler: ComponentHandler<"components.overview"> = async (ctx) => {
  const { workspaceSettings } = await ctx.clockify.workspaces.get();
  const list = await summaries(
    database(ctx.db),
    ctx.workspaceId,
    calendarOf(workspaceSettings),
    Date.now(),
  );
  return defineComponent({
    ...page("components.overview"),
    body: list.length
      ? list.flatMap((summary) => describe(summary, false))
      : [
          "No retainers yet. An administrator adds them in the add-on settings.",
        ],
  })(ctx);
};
export default handler;
