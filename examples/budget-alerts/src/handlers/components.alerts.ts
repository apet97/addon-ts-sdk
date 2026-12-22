import { form, table } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { alertCount, alerts, budgets, database } from "../lib/budgets.js";
import { acknowledgeField, alertColumns, budgetColumns } from "../lib/views.js";

const handler: ComponentHandler<"components.alerts"> = async (ctx) => {
  const db = database(ctx.db);
  const raised = await alerts(db, ctx.workspaceId);
  // Also those that so many newer ones follow that the table does not show them.
  const open = await alerts(db, ctx.workspaceId, { unacknowledged: true });
  return defineComponent({
    ...page("components.alerts"),
    body: [
      table({
        caption: "Budgets in their current period",
        columns: budgetColumns,
        rows: await budgets(db, ctx.workspaceId),
        key: ({ projectId, unit }) => `${projectId}:${unit}`,
        order: (a, b) =>
          a.projectName.localeCompare(b.projectName) ||
          a.unit.localeCompare(b.unit),
        empty:
          "No project has an active manual time or money estimate. Add one to a project in Clockify, then run Recompute in the add-on settings.",
      }),
      table({
        caption: "Alerts, newest first",
        columns: alertColumns,
        rows: raised,
        total: await alertCount(db, ctx.workspaceId),
        key: ({ id }) => id,
        order: (a, b) => b.number - a.number,
        empty: "No alerts yet.",
      }),
      ...(open.length
        ? [
            form({
              id: "acknowledge",
              action: "/actions/acknowledge",
              fields: [acknowledgeField(open)],
              submit: "Acknowledge",
              values: {},
            }),
          ]
        : []),
    ],
  })(ctx);
};
export default handler;
