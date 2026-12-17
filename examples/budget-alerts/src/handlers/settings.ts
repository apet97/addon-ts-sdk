import { form } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { configOf, database } from "../lib/budgets.js";
import { configFields } from "../lib/views.js";

const handler: ComponentHandler<"settings"> = async (ctx) => {
  const config = await configOf(database(ctx.db), ctx.workspaceId);
  return defineComponent({
    ...page("settings"),
    body: [
      "Budgets come from the active time and money estimates of your projects. Time entry webhooks keep each time budget current. Recompute reads the projects and the detailed report every hour; run it now after you change an estimate.",
      config.secret
        ? "A signing secret is saved. It is not shown again."
        : "No signing secret is saved.",
      form({
        id: "configure",
        action: "/actions/configure",
        fields: configFields,
        submit: "Save",
        values: {
          thresholds: config.thresholds.join(", "),
          destination: config.destination ?? "",
          timeZone: config.timeZone,
        },
      }),
    ],
  })(ctx);
};
export default handler;
