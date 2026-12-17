import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { database, retainers } from "../lib/retainers.js";

const handler: ComponentHandler<"settings"> = async (ctx) => {
  const list = await retainers(database(ctx.db), ctx.workspaceId);
  return defineComponent({
    ...page("settings"),
    body: [
      "Webhooks keep each total current. Reconcile compares the totals with the detailed report every hour; run it now to correct them at once.",
      ...list.map(
        ({ target, budgetSeconds, period, startDay, timeZone, rollover }) =>
          `${target.name} (${target.kind}): ${budgetSeconds / 3600} h per ${period.kind === "days" ? `${period.days} days` : period.kind} from ${startDay}, ${timeZone}, rollover ${rollover}.`,
      ),
    ],
  })(ctx);
};
export default handler;
